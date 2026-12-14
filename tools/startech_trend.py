#!/usr/bin/env python3
"""Czyta historie skrotow i liczy TEMPA - to, czego pojedyncza migawka nie da.

Pojedynczy eksport mowi "nitrobenzenu jest 32 mln". Dwa eksporty mowia
"przybywa 40 tys. na minute" albo "ubywa, zostalo 3 godziny". Dopiero to
drugie jest informacja, na ktorej mozna cos zrobic.

Uzycie:
    startech_trend.py [katalog_repo] [ile_ostatnich]

Wypisuje raport tekstowy; przy -j zwraca JSON do dalszej obrobki.
"""

import json
import os
import sys
from datetime import datetime

HISTORY_DIR = "historia"
TICKS_PER_SEC = 20


def load(root, n):
    hdir = os.path.join(root, HISTORY_DIR)
    files = sorted(f for f in os.listdir(hdir) if f.endswith(".json"))
    out = []
    for f in files[-n:]:
        try:
            with open(os.path.join(hdir, f)) as fh:
                out.append(json.load(fh))
        except (ValueError, OSError):
            continue
    return out


def parse_at(s):
    try:
        return datetime.fromisoformat(str(s))
    except ValueError:
        return None


def report(snaps):
    if len(snaps) < 2:
        return {"error": "potrzebne co najmniej dwa skroty; mam %d" % len(snaps)}
    a, b = snaps[0], snaps[-1]
    ta, tb = parse_at(a["at"]), parse_at(b["at"])
    if not ta or not tb:
        return {"error": "nieczytelne znaczniki czasu"}
    secs = (tb - ta).total_seconds()
    if secs <= 0:
        return {"error": "zerowy odstep czasu miedzy skrotami"}
    mins = secs / 60.0

    r = {"od": a["at"], "do": b["at"], "minut": round(mins, 1),
         "probek": len(snaps)}

    # energia
    # Skroty sprzed poprawki maja pole "flux" w FE. Nowe maja "flux_eu".
    # Raportujemy zawsze w EU, bo w EU liczy sie koszt receptur.
    def flux_eu(d):
        e = d.get("energy") or {}
        if "flux_eu" in e:
            return int(e["flux_eu"])
        return int(e.get("flux") or 0) // 4

    ea, eb = flux_eu(a), flux_eu(b)
    d = eb - ea
    r["energia"] = {
        "od": ea, "do": eb, "delta": d,
        "eu_na_tyk": round(d / (secs * TICKS_PER_SEC), 1),
    }
    if d < 0:
        r["energia"]["do_zera_godzin"] = round(eb / (-d / (secs / 3600.0)), 1)

    # plyny - tylko te, ktore sie ruszyly
    ruch = []
    for k in set(a["fluids"]) | set(b["fluids"]):
        va, vb = a["fluids"].get(k, 0), b["fluids"].get(k, 0)
        if va == vb:
            continue
        ruch.append({"plyn": k, "od": va, "do": vb,
                     "mb_na_min": round((vb - va) / mins, 1)})
    ruch.sort(key=lambda x: -abs(x["mb_na_min"]))
    r["plyny_ruch"] = ruch[:20]
    r["plyny_bez_ruchu"] = len(set(a["fluids"]) & set(b["fluids"])) - len(ruch)

    # maszyny ktore przestaly pracowac
    def wset(s):
        return {(w[0], tuple(w[1])) for w in s.get("working") or []}
    def sset(s):
        return {(x[0], tuple(x[1])) for x in s.get("suspended") or []}

    stanely = wset(a) - wset(b)
    ruszyly = wset(b) - wset(a)
    # Dwie zupelnie rozne rzeczy wygladaja tu identycznie, wiec je rozdzielamy.
    # Maszyna, ktora wypadla z "working" i siedzi w "suspended", ma wczytana
    # recepture z ZAMROZONYM postepem - brakuje jej wejscia albo zatkalo sie
    # wyjscie, i to warto obejrzec. Maszyna, ktorej nie ma w zadnej z list,
    # po prostu skonczyla cykl i czeka; to normalny odpoczynek.
    # Zmierzone: 34 z 37 maszyn w stanie suspend mialo przez 172 min dokladnie
    # ten sam postep, a w grupie "working" postep ruszyl sie w 15 z 16.
    # Skroty po poprawce z 14.11 niosa powod w trzecim polu wpisu suspended.
    susp_b = {}
    for x in b.get("suspended") or []:
        susp_b[(x[0], tuple(x[1]))] = x[2] if len(x) > 2 else "zamrozona"
    r["przestaly_pracowac"] = [list(x) + [susp_b.get(x, "skonczyla")]
                               for x in sorted(stanely)][:15]
    r["wylaczone_pokrywa"] = sorted(
        [list(k) for k, v in susp_b.items() if v == "wylaczona-pokrywa"])[:15]
    r["bez_pradu"] = sorted(
        [list(k) for k, v in susp_b.items() if v == "brak-pradu"])[:15]
    r["zaczely_pracowac"] = [list(x) for x in sorted(ruszyly)][:15]

    # nowe zatkania
    def capset(s):
        return {(c[0], tuple(c[1])) for c in s.get("caps_open") or []}
    nowe = capset(b) - capset(a)
    r["nowe_zatkania"] = [list(x) for x in sorted(nowe)]
    r["zatkania_razem"] = len(capset(b))

    r["status"] = {"od": a.get("status"), "do": b.get("status")}
    r["niezlozone"] = b.get("unformed") or []
    return r


def human(r):
    if "error" in r:
        return "  " + r["error"]
    L = []
    L.append("okres: %s -> %s  (%.1f min, %d probek)"
             % (r["od"], r["do"], r["minut"], r["probek"]))
    e = r["energia"]
    kier = "przybywa" if e["delta"] >= 0 else "UBYWA"
    L.append("")
    L.append("ENERGIA  %s  %+d EU  =  %+.1f EU/tyk"
             % (kier, e["delta"], e["eu_na_tyk"]))
    if "do_zera_godzin" in e:
        L.append("         przy tym tempie do zera: %.1f h" % e["do_zera_godzin"])
    if r["plyny_ruch"]:
        L.append("")
        L.append("PLYNY W RUCHU (%d bez zmian)" % r["plyny_bez_ruchu"])
        for p in r["plyny_ruch"]:
            L.append("   %-28s %+12.1f mB/min   %d -> %d"
                     % (p["plyn"], p["mb_na_min"], p["od"], p["do"]))
    if r["przestaly_pracowac"]:
        L.append("")
        L.append("PRZESTALY PRACOWAC  (zamrozona = postep stoi bez znanej przyczyny)")
        for row in r["przestaly_pracowac"]:
            t, p = row[0], row[1]
            why = row[2] if len(row) > 2 else ""
            L.append("   %-28s x%s/z%s y%-4s %s" % (t, p[0], p[2], p[1], why))
    if r["nowe_zatkania"]:
        L.append("")
        L.append("NOWE ZATKANIA (limit bez voidowania)")
        for f, p in r["nowe_zatkania"]:
            L.append("   %-28s x%s/z%s y%s" % (f, p[0], p[2], p[1]))
    if r.get("wylaczone_pokrywa"):
        L.append("")
        L.append("WYLACZONE POKRYWA machine_controller  (celowo, nie awaria)")
        for t, p2 in r["wylaczone_pokrywa"]:
            L.append("   %-28s x%s/z%s y%s" % (t, p2[0], p2[2], p2[1]))
    if r.get("bez_pradu"):
        L.append("")
        L.append("GLODZONE PRADEM  (zapas EU w maszynie blisko zera)")
        for t, p2 in r["bez_pradu"]:
            L.append("   %-28s x%s/z%s y%s" % (t, p2[0], p2[2], p2[1]))
    if r["niezlozone"]:
        L.append("")
        L.append("NIEZLOZONE MULTIBLOKI")
        for t, p in r["niezlozone"]:
            L.append("   %-28s x%s/z%s y%s" % (t, p[0], p[2], p[1]))
    return "\n".join(L)


def main():
    args = [a for a in sys.argv[1:] if a != "-j"]
    as_json = "-j" in sys.argv
    root = args[0] if args else "."
    n = int(args[1]) if len(args) > 1 else 2
    snaps = load(root, n)
    r = report(snaps)
    print(json.dumps(r, indent=1) if as_json else human(r))
    return 0


if __name__ == "__main__":
    sys.exit(main())
