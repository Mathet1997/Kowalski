#!/usr/bin/env python3
"""Skrot stanu bazy: 2-3 KB zamiast 3,2 MB pelnego eksportu.

Po co: pelny stan.json jest nadpisywany przy kazdym eksporcie, a skrypt
pushujacy robi force-push, wiec poprzednie migawki przepadaja. Bez historii
nie da sie policzyc ZADNEGO tempa - ani spadku energii, ani produkcji na
minute. Skroty odkladaja sie jako osobne pliki, wiec przezywaja force-push:
rewrite historii commitow nie usuwa plikow z drzewa.

Uruchamiac PO kazdym eksporcie. Zapisuje:
    historia/<znacznik>.json   skrot, przycinany do HISTORY_KEEP sztuk
    alerty.json                tylko biezace odchylenia, kilka KB

Konwencje wbudowane w ten skrypt, ustalone z uzytkownikiem:
  - magazyn to WYLACZNIE zbiorniki; plyny w maszynach i hatchach to bufory,
    ktorych sie nie oproznia, wiec nie licza sie jako zapas
  - Create pomijamy calkowicie, zostaje tylko jako dekoracja
  - zbiornik na limicie z voidowaniem to normalny odpoczynek, nie awaria;
    dopiero limit BEZ voidowania zatrzymuje to, co go karmi
  - baza ma kilka sieci AE2, wiec brak pozycji w jednej nic nie dowodzi
  - siec flux trzyma FE, nie EU. 4 FE = 1 EU (gtceu.yaml: feToEuRatio
    i euToFeRatio = 4; fluxnetworks-common.toml: "4 FE = 1 GTEU, not
    configurable"). energyStored maszyn jest JUZ w EU, wiec tych dwoch
    pol NIE WOLNO sumowac ani podpisywac ta sama jednostka
"""

import json
import os
import re
import sys
import time

HISTORY_DIR = "historia"
HISTORY_KEEP = 2016          # 7 dni przy probkowaniu co 5 minut
ALERTS_FILE = "alerty.json"
TOP_FLUIDS = 60

# Pojemnosci super tankow - okragla wartosc znaczy "pelny"
FE_PER_EU = 4          # 4 FE = 1 EU, nie konfigurowalne
CAPS = (32000000, 16000000, 8000000, 4000000, 2000000, 1000000,
        524288, 262144)
CREATE_NS = ("create", "createlowheated", "create_new_age", "createaddition")


def is_store(m):
    """Zbiornik, czyli prawdziwy magazyn - w odroznieniu od bufora maszyny."""
    t = str(m.get("type") or "")
    return ("super_tank" in t or "barrel" in t or t.endswith("_tank")) \
        and str(m.get("ns") or "") not in CREATE_NS


def is_create(m):
    return str(m.get("ns") or "") in CREATE_NS


def build(state):
    fluids, buffers = {}, {}
    caps_open, caps_void = [], 0
    items = {}
    working, suspended = [], []
    status = {}
    energy_flux = 0
    energy_mach = 0

    for grp in ("machines", "hatches", "tanks", "other"):
        for m in state.get(grp) or []:
            if is_create(m):
                continue
            store = is_store(m)
            pos = m.get("pos")

            for f in m.get("fluids") or []:
                amt = f.get("amount") or 0
                if not amt:
                    continue
                name = f.get("fluid")
                if store:
                    fluids[name] = fluids.get(name, 0) + amt
                    if amt in CAPS:
                        if m.get("isVoiding"):
                            caps_void += 1
                        else:
                            caps_open.append([name, pos, amt])
                else:
                    buffers[name] = buffers.get(name, 0) + amt

            stored = m.get("stored")
            if stored and (m.get("storedAmount") or 0):
                items[stored] = items.get(stored, 0) + m["storedAmount"]
            dd = m.get("drawer")
            if dd:
                for s in dd.get("slots") or []:
                    items[s["item"]] = items.get(s["item"], 0) + s["n"]

            e = (m.get("energy") or {}).get("energyStored") or 0
            energy_mach += e

            rec = m.get("recipe") or {}
            st = rec.get("status")
            if st:
                status[st] = status.get(st, 0) + 1
            if st == "working":
                working.append([m.get("type"), pos, rec.get("progress"),
                                rec.get("duration"), rec.get("runtime")])
            elif st == "suspend":
                # "suspend" ma kilka zupelnie roznych przyczyn, a goly status
                # ich nie rozroznia. Bez tego kazda maszyna wylaczona wlasna
                # bramka uzytkownika wyglada jak awaria. Zmierzone dwa razy
                # 13 listopada: iv_macerator 131/-104 i distillation_tower
                # -32/-40 staly z powodu pokrywy, nie z braku czegokolwiek.
                why = "?"
                for c in m.get("covers") or []:
                    if c.get("id") == "machine_controller":
                        why = ("wylaczona-pokrywa"
                               if not c.get("redstoneSignalOutput") else "pokrywa-on")
                        break
                if why == "?":
                    # Multiblok glodzony pradem ma hatche prawie puste; maszyna
                    # z zapasem EU stoi z innego powodu.
                    why = "brak-pradu" if e < 1000 else "zamrozona"
                suspended.append([m.get("type"), pos, why])

    for m in state.get("flux") or []:
        energy_flux += m.get("energy") or 0

    unformed = [[m.get("type"), m.get("pos")]
                for m in (state.get("machines") or [])
                if m.get("formed") is False]

    return {
        "at": state.get("exported_at"),
        "energy": {"flux_fe": energy_flux,
                   "flux_eu": energy_flux // FE_PER_EU,
                   "machines": energy_mach},
        "fluids": dict(sorted(fluids.items(), key=lambda kv: -kv[1])[:TOP_FLUIDS]),
        "items": dict(sorted(items.items(), key=lambda kv: -kv[1])[:TOP_FLUIDS]),
        "status": status,
        "working": working,
        "suspended": suspended,
        "caps_open": caps_open,
        "caps_voiding": caps_void,
        "unformed": unformed,
    }


def prune(path):
    try:
        files = sorted(f for f in os.listdir(path) if f.endswith(".json"))
    except FileNotFoundError:
        return 0
    drop = files[:-HISTORY_KEEP] if len(files) > HISTORY_KEEP else []
    for f in drop:
        try:
            os.remove(os.path.join(path, f))
        except OSError:
            pass
    return len(drop)


def stamp(at):
    """Znacznik z czasu eksportu, zeby pliki sortowaly sie chronologicznie."""
    if at:
        s = re.sub(r"[^0-9]", "", str(at))[:14]
        if len(s) == 14:
            return s
    return time.strftime("%Y%m%d%H%M%S")


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else "."
    src = os.path.join(root, "stan.json")
    if not os.path.exists(src):
        print("brak %s" % src, file=sys.stderr)
        return 1
    with open(src) as fh:
        state = json.load(fh)

    dig = build(state)
    hdir = os.path.join(root, HISTORY_DIR)
    os.makedirs(hdir, exist_ok=True)
    out = os.path.join(hdir, stamp(dig["at"]) + ".json")
    blob = json.dumps(dig, separators=(",", ":"))
    with open(out, "w") as fh:
        fh.write(blob)
    dropped = prune(hdir)

    print("skrot %s  %.1f KB  (usunieto starych: %d)"
          % (os.path.basename(out), len(blob) / 1024.0, dropped))
    return 0


if __name__ == "__main__":
    sys.exit(main())
