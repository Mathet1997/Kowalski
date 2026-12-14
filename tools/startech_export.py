#!/usr/bin/env python3
"""
startech_export.py - eksport stanu fabryki GregTech/AE2 z zapisu swiata Minecraft do JSON.

Czyta pliki regionow (.mca) w formacie Anvil, wyciaga stan maszyn, hatchy, tankow
i komponentow AE2, zapisuje jako jeden plik JSON.

Bez zaleznosci zewnetrznych - czysty Python 3.8+.

Uzycie:
    python3 startech_export.py /sciezka/do/world -o stan.json
    python3 startech_export.py /sciezka/do/world -o stan.json --near 117,90,-111 --radius 40
    python3 startech_export.py /sciezka/do/world -o stan.json --quiet

Autor: wygenerowane dla serwera Star Technology.
"""

import argparse
import datetime
import glob
import gzip
import json
import os
import re
import struct
import sys
import zlib

# ---------------------------------------------------------------- NBT parser

TAG_END = 0
TAG_BYTE = 1
TAG_SHORT = 2
TAG_INT = 3
TAG_LONG = 4
TAG_FLOAT = 5
TAG_DOUBLE = 6
TAG_BYTE_ARRAY = 7
TAG_STRING = 8
TAG_LIST = 9
TAG_COMPOUND = 10
TAG_INT_ARRAY = 11
TAG_LONG_ARRAY = 12


class NBTReader:
    """Minimalny czytnik NBT (big-endian, format Javy)."""

    __slots__ = ("d", "p")

    def __init__(self, data):
        self.d = data
        self.p = 0

    def u1(self):
        v = self.d[self.p]
        self.p += 1
        return v

    def i1(self):
        v = struct.unpack_from(">b", self.d, self.p)[0]
        self.p += 1
        return v

    def i2(self):
        v = struct.unpack_from(">h", self.d, self.p)[0]
        self.p += 2
        return v

    def u2(self):
        v = struct.unpack_from(">H", self.d, self.p)[0]
        self.p += 2
        return v

    def i4(self):
        v = struct.unpack_from(">i", self.d, self.p)[0]
        self.p += 4
        return v

    def i8(self):
        v = struct.unpack_from(">q", self.d, self.p)[0]
        self.p += 8
        return v

    def f4(self):
        v = struct.unpack_from(">f", self.d, self.p)[0]
        self.p += 4
        return v

    def f8(self):
        v = struct.unpack_from(">d", self.d, self.p)[0]
        self.p += 8
        return v

    def string(self):
        n = self.u2()
        s = self.d[self.p:self.p + n]
        self.p += n
        return s.decode("utf-8", errors="replace")

    def payload(self, t):
        if t == TAG_BYTE:
            return self.i1()
        if t == TAG_SHORT:
            return self.i2()
        if t == TAG_INT:
            return self.i4()
        if t == TAG_LONG:
            return self.i8()
        if t == TAG_FLOAT:
            return self.f4()
        if t == TAG_DOUBLE:
            return self.f8()
        if t == TAG_BYTE_ARRAY:
            n = self.i4()
            v = self.d[self.p:self.p + n]
            self.p += n
            return list(v)
        if t == TAG_STRING:
            return self.string()
        if t == TAG_LIST:
            it = self.u1()
            n = self.i4()
            if n <= 0:
                return []
            return [self.payload(it) for _ in range(n)]
        if t == TAG_COMPOUND:
            out = {}
            while True:
                tt = self.u1()
                if tt == TAG_END:
                    break
                name = self.string()
                out[name] = self.payload(tt)
            return out
        if t == TAG_INT_ARRAY:
            n = self.i4()
            v = struct.unpack_from(">%di" % n, self.d, self.p)
            self.p += 4 * n
            return list(v)
        if t == TAG_LONG_ARRAY:
            n = self.i4()
            v = struct.unpack_from(">%dq" % n, self.d, self.p)
            self.p += 8 * n
            return list(v)
        raise ValueError("nieznany tag %d na pozycji %d" % (t, self.p))


def parse_nbt(data):
    r = NBTReader(data)
    if r.u1() != TAG_COMPOUND:
        return None
    r.string()  # nazwa roota, zwykle pusta
    return r.payload(TAG_COMPOUND)


def read_region(path):
    """Generator: (chunk_x, chunk_z, nbt) dla kazdego obecnego chunka w regionie."""
    try:
        with open(path, "rb") as f:
            header = f.read(8192)
            if len(header) < 8192:
                return
            for i in range(1024):
                off = int.from_bytes(header[i * 4:i * 4 + 3], "big")
                cnt = header[i * 4 + 3]
                if off == 0 or cnt == 0:
                    continue
                f.seek(off * 4096)
                raw = f.read(cnt * 4096)
                if len(raw) < 5:
                    continue
                length = int.from_bytes(raw[0:4], "big")
                comp = raw[4]
                payload = raw[5:4 + length]
                try:
                    if comp == 1:
                        payload = gzip.decompress(payload)
                    elif comp == 2:
                        payload = zlib.decompress(payload)
                    elif comp != 3:
                        continue
                    nbt = parse_nbt(payload)
                except Exception:
                    continue
                if nbt is not None:
                    yield (i % 32, i // 32, nbt)
    except (IOError, OSError) as e:
        print("  ostrzezenie: nie mozna odczytac %s (%s)" % (path, e), file=sys.stderr)


# ------------------------------------------------------- wyciaganie zawartosci

def short_id(full_id):
    """gtceu:large_wiremill -> large_wiremill"""
    s = str(full_id)
    return s.split(":", 1)[1] if ":" in s else s


def namespace(full_id):
    s = str(full_id)
    return s.split(":", 1)[0] if ":" in s else ""


def fluid_name(fluid_dict):
    if not isinstance(fluid_dict, dict):
        return None
    fn = fluid_dict.get("FluidName")
    if not fn or fn == "minecraft:empty":
        return None
    return short_id(fn)


def _tank_storages(container, io=None):
    """Rozbiera kontener w formacie {"storages": [{"p": {FluidName, Amount}}, ...]}."""
    out = []
    if not isinstance(container, dict):
        return out
    for s in (container.get("storages") or []):
        if not isinstance(s, dict):
            continue
        p = s.get("p")
        name = fluid_name(p)
        if not name:
            continue
        amt = p.get("Amount", 0) or 0
        if not amt:
            continue
        entry = {"fluid": name, "amount": amt}
        if io:
            entry["io"] = io
        out.append(entry)
    return out


def extract_fluids(be):
    """Zwraca liste plynow w maszynie/hatchu: [{"fluid": nazwa, "amount": mB}].

    Trzy rozne ksztalty NBT, bo GregTech trzyma plyny inaczej w zaleznosci od bloku:

      tank.storages          - hatche i multibloki
      importFluids           - zbiornik WEJSCIOWY pojedynczej maszyny   -> io: IN
      exportFluids           - zbiornik WYJSCIOWY pojedynczej maszyny   -> io: OUT
      stored / storedAmount  - super tanki i barrels

    Pulapka: wczesniejsza wersja czytala tylko tank.storages, przez co KAZDA
    pojedyncza maszyna raportowala sie jako pusta, nawet gdy miala pelne zbiorniki
    i mielila bez przerwy. Nie wyciagaj z braku plynow wniosku, zanim nie sprawdzisz,
    ktorego pola brakuje.
    """
    out = []
    out += _tank_storages(be.get("tank"))
    out += _tank_storages(be.get("importFluids"), "IN")
    out += _tank_storages(be.get("exportFluids"), "OUT")
    # super tanki / barrels trzymaja plyn inaczej
    stored = be.get("stored")
    name = fluid_name(stored)
    if name:
        amt = be.get("storedAmount", 0) or 0
        if amt:
            out.append({"fluid": name, "amount": amt})
    return out


def extract_lock(be):
    """Zarezerwowany plyn (lockedFluid) - w tanku albo w hatchu."""
    for src in (be.get("lockedFluid"), (be.get("tank") or {}).get("lockedFluid")):
        name = fluid_name(src)
        if name:
            return name
    return None


def extract_item_lock(be):
    """Przedmiot, na ktory zablokowano Super Chest (klucz NBT "lockedItem").

    QuantumChestMachine.saveCustomPersistedData zapisuje go zawsze, niezaleznie
    od zawartosci:

        tag.put("lockedItem", lockedItem.serializeNBT())

    CustomItemStackHandler serializuje sie jak zwykly ItemStackHandler, czyli
    {"Size": 1, "Items": [{"Slot": 0, "id": "...", "Count": 1}]}. Pusta blokada
    to brak listy "Items" albo pusta lista.

    To jest WAZNE przy skrzyniach pustych: skrzynia bez pola "stored" moze byc
    zablokowana na konkretny surowiec i czekac na dostawe. Bez tego pola kazda
    taka skrzynia wyglada w eksporcie jak nieuzywana.
    """
    node = be.get("lockedItem")
    if not isinstance(node, dict):
        return None
    for it in (node.get("Items") or []):
        if isinstance(it, dict) and it.get("id") and it["id"] != "minecraft:air":
            return short_id(it["id"])
    return None


def extract_items(be):
    """Przedmioty w inventory/storage maszyny."""
    out = []
    for key in ("inventory", "circuitInventory", "importItems", "exportItems"):
        node = be.get(key)
        if not isinstance(node, dict):
            continue
        storage = node.get("storage")
        if not isinstance(storage, dict):
            continue
        for it in (storage.get("Items") or []):
            if not isinstance(it, dict):
                continue
            iid = it.get("id")
            if not iid:
                continue
            rec = {
                "slot_group": key,
                "item": short_id(iid),
                "count": it.get("Count", 1),
            }
            # Numer ukladu programowalnego. Siedzi w tag.Configuration i jest
            # ustawiany w GUI, a nie wkladany jako osobny przedmiot - bez
            # niego widac tylko, ZE obwod jest, a nie na co ustawiony.
            # A to wlasnie ten numer decyduje, ktora receptura sie uruchomi:
            # ta sama destylarka na ukladzie 2 robi nafte, a na 4 benzen.
            tag = it.get("tag")
            if isinstance(tag, dict) and "Configuration" in tag:
                rec["circuit"] = tag["Configuration"]
            out.append(rec)
    return out


def extract_recipe_logic(be):
    rl = be.get("recipeLogic")
    if not isinstance(rl, dict):
        return None
    return {
        "active": bool(rl.get("isActive")),
        "status": rl.get("status"),
        "progress": rl.get("progress"),
        "duration": rl.get("duration"),
        "runtime": rl.get("totalContinuousRunningTime"),
    }


AE2_PART_FIELDS = (
    "priority", "blocking_mode", "blocking_type", "lock_crafting_mode",
    "access", "storage_filter", "filter_on_extract", "fuzzy_mode",
    "reportingValue", "lastReportedValue", "customName",
)


def _pattern_side(entries):
    """Zamienia liste skladnikow/produktow patternu na czytelna postac.

    Obsluguje dwa formaty: processing pattern (klucze "#" i "#c") oraz
    crafting pattern (klucz "Count"); w tym drugim wyjscie bywa pojedynczym
    slownikiem zamiast listy.
    """
    if isinstance(entries, dict):
        entries = [entries]
    out = []
    for e in (entries or []):
        if not isinstance(e, dict) or not e.get("id"):
            continue
        count = e.get("#")
        if count is None:
            count = e.get("Count", 1)
        item = {"id": short_id(e["id"]), "count": count}
        kind = e.get("#c")
        if kind and kind != "ae2:i":
            item["kind"] = short_id(kind)  # ae2:f = plyn
        tag = e.get("tag")
        if isinstance(tag, dict) and "Configuration" in tag:
            item["circuit"] = tag["Configuration"]
        out.append(item)
    return out


def extract_patterns(part):
    """Patterny z pattern providera: skladniki, produkty, numer circuita."""
    pats = part.get("patterns")
    if not isinstance(pats, list):
        pats = part.get("pattern")  # Assembler Matrix trzyma je pod ta nazwa
    if not isinstance(pats, list):
        return []
    out = []
    for p in pats:
        if not isinstance(p, dict):
            continue
        tag = p.get("tag")
        if not isinstance(tag, dict):
            continue
        ins = _pattern_side(tag.get("in"))
        outs = _pattern_side(tag.get("out"))
        if not ins and not outs:
            continue
        entry = {"in": ins, "out": outs}
        if isinstance(tag.get("recipe"), str):
            entry["recipe"] = tag["recipe"]
        for i in ins:
            if "circuit" in i:
                entry["circuit"] = i["circuit"]
                break
        out.append(entry)
    return out


def extract_upgrades(part):
    """Karty w upgrade slotach (np. Programmed Circuit Card)."""
    up = part.get("upgrades")
    items = []
    if isinstance(up, dict):
        storage = up.get("storage")
        if isinstance(storage, dict):
            items = storage.get("Items") or []
    elif isinstance(up, list):
        items = up
    return [short_id(i["id"]) for i in items
            if isinstance(i, dict) and i.get("id")]


def extract_ae2_config(val):
    """Konfiguracja interfejsu/providera AE2: co ma trzymac i co faktycznie trzyma.

        "config":  [{"#c": "ae2:f", "#": 4000, "id": "minecraft:water"}, {}, ...]
        "storage": [ ...to samo, ale stan rzeczywisty... ]

    "#c" to kanal (ae2:i przedmioty, ae2:f plyny), "#" to ilosc. Puste sloty
    sa pustymi slownikami i je pomijamy.

    To jest jedyny sposob, zeby z danych odczytac, CZYM karmiona jest maszyna
    stojaca obok - a stad wywnioskowac, jaka receptura na niej chodzi.
    """
    def pick(key):
        lst = val.get(key)
        if not isinstance(lst, list):
            return []
        out = []
        for it in lst:
            if not isinstance(it, dict) or not it.get("id"):
                continue
            e = {"id": short_id(it["id"]), "ch": str(it.get("#c", "?"))}
            n = it.get("#")
            if isinstance(n, (int, float)):
                e["n"] = n
            out.append(e)
        return out

    out = {}
    cfg = pick("config")
    if cfg:
        out["config"] = cfg
    sto = pick("storage")
    if sto:
        out["storage"] = sto
    return out


def extract_cable_parts(be, with_patterns=False):
    """Czesci AE2 przypiete do cable_bus: storage busy, interfejsy, pattern providery..."""
    parts = []
    for side, val in be.items():
        if not isinstance(val, dict):
            continue
        pid = val.get("id")
        if not pid:
            continue
        entry = {"side": side, "part": short_id(pid)}
        for f in AE2_PART_FIELDS:
            if f in val and isinstance(val[f], (int, str)):
                entry[f] = val[f]
        ups = extract_upgrades(val)
        if ups:
            entry["upgrades"] = ups
        if "interface" in entry["part"] or "provider" in entry["part"]:
            cfg = extract_ae2_config(val)
            if cfg:
                entry.update(cfg)
        if "pattern" in entry["part"]:
            pats = extract_patterns(val)
            entry["pattern_count"] = len(pats)
            if with_patterns and pats:
                entry["patterns"] = pats
        parts.append(entry)
    return parts


# ------------------------------------------------------------------ zbieranie

MACHINE_NAMESPACES = ("gtceu", "start_core")
# Tylko te przestrzenie nazw maja wlasna obsluge w galezi nizej. Wczesniej byly
# tu takze "create" i "thermal" - wpadaly do tej galezi, nie pasowaly do zadnego
# warunku i ginely bez sladu. Teraz lapie je catch-all.
INTERESTING_OTHER = ("expatternprovider", "ae2")


COVER_FIELDS = (
    "transferRate", "globalTransferLimit", "isWorkingEnabled", "io",
    "transferMode", "distributionMode", "manualIOMode", "workingEnabled",
    "voidingMode", "isVoiding", "redstoneSignalOutput", "mode", "limit",
    "threshold", "fluidFilter", "itemFilter",
)


def extract_covers(be):
    """Covery GregTecha: robot army, pompy, limitery, filtry.

    Zwraca liste {side, id, ...ustawienia}. Bez tego nie widac, co naprawde
    ogranicza maszyne - poziom w zbiorniku bywa wartoscia zadana przez cover,
    a nie wynikiem produkcji.
    """
    cov = be.get("cover")
    if not isinstance(cov, dict) or not cov:
        return []
    out = []
    for side, val in cov.items():
        if not isinstance(val, dict):
            continue
        uid = val.get("uid") or {}
        cid = uid.get("id")
        if not cid:
            continue
        entry = {"side": side, "id": short_id(cid)}
        payload = val.get("payload")
        data = payload.get("d") if isinstance(payload, dict) else None
        if isinstance(data, dict):
            for f in COVER_FIELDS:
                v = data.get(f)
                if isinstance(v, (int, str)):
                    entry[f] = v
            fh = data.get("filterHandler")
            if isinstance(fh, dict):
                fi = fh.get("filterItem")
                if isinstance(fi, dict) and fi.get("id") \
                        and fi["id"] != "minecraft:air":
                    entry["filter"] = short_id(fi["id"])
        out.append(entry)
    return out


def extract_drawer(be):
    """Czyta szuflady Functional Storage (oak_1 / oak_2 / oak_4).

    Zawartosc siedzi w handler.BigItems - mapie slot -> wpis:

        handler = {"BigItems": {
            "0": {"Amount": 56, "Stack": {"id": "gtceu:chromium_trioxide_dust",
                                          "Count": 64}}, ... }}

    Pulapka: liczy sie "Amount", a NIE Stack.Count. Stack.Count to rozmiar
    stosu do wyswietlenia, wiec szuflada z Amount 0 i wypelnionym Stack.id
    jest PUSTA, ale ZABLOKOWANA na ten przedmiot - pamieta, co ma trzymac.
    Takich slotow jest w bazie wiecej niz pelnych, a wygladaja identycznie,
    jesli patrzy sie tylko na Stack.

    Zwraca {"slots": [...], "locked": [...]} - pelne i zablokowane-puste
    osobno, bo to dwie rozne informacje.
    """
    handler = be.get("handler")
    if not isinstance(handler, dict):
        return None
    big = handler.get("BigItems")
    if not isinstance(big, dict):
        return None

    slots, locked = [], []
    for key in sorted(big.keys(), key=lambda s: (len(s), s)):
        rec = big[key]
        if not isinstance(rec, dict):
            continue
        stack = rec.get("Stack")
        if not isinstance(stack, dict):
            continue
        iid = stack.get("id")
        if not iid or iid == "minecraft:air":
            continue
        try:
            amt = int(rec.get("Amount", 0) or 0)
        except (TypeError, ValueError):
            amt = 0
        if amt > 0:
            slots.append({"slot": key, "item": short_id(iid), "n": amt})
        else:
            locked.append({"slot": key, "item": short_id(iid)})

    if not slots and not locked:
        return None
    out = {}
    if slots:
        out["slots"] = slots
    if locked:
        out["locked"] = locked
    return out


def extract_energy(be):
    """Zapas EU w bloku - energyContainer.energyStored.

    Potrzebne, bo multiblok nie startuje, dopoki nie uzbiera energii: fusion
    wymaga od 40 mln EU (plazma helowa) do 600 mln. Bez tego pola kontroler,
    ktory wlasnie sie laduje, i taki, ktory stoi bezczynnie, wygladaja tak
    samo - oba sa "idle".

    feToEu mowi, ktorym kierunkiem ustawiony jest konwerter; odwrocony
    konwerter to cicha awaria, ktorej inaczej nie widac.
    """
    ec = be.get("energyContainer")
    if not isinstance(ec, dict):
        return None
    out = {}
    try:
        v = int(ec.get("energyStored", 0) or 0)
    except (TypeError, ValueError):
        v = 0
    if v:
        out["energyStored"] = v
    if "feToEu" in ec and isinstance(ec["feToEu"], (int, float)):
        out["feToEu"] = ec["feToEu"]
    return out or None


CELL_ID_MARKERS = ("storage_cell", "storage_component", "portable_",
                   "infinity_cell", "_cell")


def extract_storage_cells(be, with_contents=True):
    """Czyta komorki AE2 z inwentarza bloku (ME Drive, ME Chest, IO Port, workbench).

    Zawartosc komorki siedzi w NBT samego przedmiotu:

        tag = {
            "ic":   <ile roznych typow>,
            "keys": [ {"#c": "ae2:i", "id": "gtceu:graphene_foil", "tag": {...}}, ... ],
            "amts": [ 896, ... ]
        }

    keys[i] odpowiada amts[i]. Kanal "#c" rozroznia przedmioty (ae2:i, sztuki)
    od plynow (ae2:f, mB). Pusta komorka ma tag = {}.

    Uwaga: to jest zawartosc KOMOREK, nie widok sieci ME. Widok sieci nie jest
    nigdzie zapisany na dysku - zeby go dostac, uzyj komendy /meexport
    (kubejs/server_scripts/utils/tools/me_export.js), ktora czyta go przez API AE2.
    """
    inv = be.get("inv")
    if not isinstance(inv, dict):
        return []

    out = []
    for slot in sorted(inv.keys()):
        it = inv[slot]
        if not isinstance(it, dict):
            continue
        cid = it.get("id")
        if not cid or not any(m in str(cid) for m in CELL_ID_MARKERS):
            continue

        tag = it.get("tag") or {}
        keys = tag.get("keys") or []
        amts = tag.get("amts") or []

        cell = {"slot": slot, "cell": short_id(cid), "types": tag.get("ic", 0) or 0}

        # Komorki nieskonczone (ExtendedAE) nic nie przechowuja - produkuja jeden
        # typ w nieskonczonosc. To, co produkuja, siedzi w tag.record, nie w keys.
        rec = tag.get("record")
        if isinstance(rec, dict) and rec.get("id"):
            cell["infinite"] = {
                "ch": str(rec.get("#c", "?")),
                "id": short_id(rec["id"]),
            }

        if with_contents and keys:
            contents = []
            for i, k in enumerate(keys):
                if not isinstance(k, dict) or not k.get("id"):
                    continue
                amt = amts[i] if i < len(amts) else 0
                try:
                    amt = int(amt)
                except (TypeError, ValueError):
                    amt = 0
                if amt <= 0:
                    continue
                contents.append({
                    "ch": str(k.get("#c", "?")),
                    "id": short_id(k["id"]),
                    "n": amt,
                })
            if contents:
                cell["contents"] = contents

        out.append(cell)
    return out


def classify(sid):
    """Zwraca kategorie block entity do grupowania w JSON."""
    if "super_tank" in sid or "large_barrel" in sid or sid.endswith("_tank"):
        return "tanks"
    if "hatch" in sid or "_bus" in sid:
        return "hatches"
    if "cable" in sid or "pipe" in sid:
        return "skip"
    return "machines"


def collect(world_dir, center=None, radius=None, include_ae2=True,
            with_patterns=False, include_other=True, verbose=True):
    region_dir = os.path.join(world_dir, "region")
    if not os.path.isdir(region_dir):
        # moze podano sciezke prosto do folderu region
        if os.path.basename(os.path.normpath(world_dir)) == "region":
            region_dir = world_dir
        else:
            raise SystemExit("Nie znaleziono folderu 'region' w %s" % world_dir)

    files = sorted(glob.glob(os.path.join(region_dir, "*.mca")))
    if not files:
        raise SystemExit("Brak plikow .mca w %s" % region_dir)

    result = {
        "machines": [],
        "hatches": [],
        "tanks": [],
        "ae2_parts": [],
        "assembler_matrix": [],
        "me_cells": [],
        "flux": [],
        "other": [],
    }
    counts = {}
    scanned_chunks = 0

    cx0 = cz0 = r2 = None
    if center is not None and radius is not None:
        cx0, _, cz0 = center
        r2 = radius * radius

    for path in files:
        if verbose:
            print("  czytam %s" % os.path.basename(path), file=sys.stderr)
        for _, _, nbt in read_region(path):
            scanned_chunks += 1
            for be in (nbt.get("block_entities") or []):
                if not isinstance(be, dict):
                    continue
                full = be.get("id")
                if not full:
                    continue
                x, y, z = be.get("x"), be.get("y"), be.get("z")
                if not isinstance(x, int):
                    continue

                if r2 is not None:
                    dx, dz = x - cx0, z - cz0
                    if dx * dx + dz * dz > r2:
                        continue

                ns = namespace(full)
                sid = short_id(full)
                counts[full] = counts.get(full, 0) + 1

                if ns in MACHINE_NAMESPACES:
                    cat = classify(sid)
                    if cat == "skip":
                        continue
                    entry = {"type": sid, "pos": [x, y, z]}

                    if be.get("isFormed") is not None:
                        entry["formed"] = bool(be.get("isFormed"))
                    rl = extract_recipe_logic(be)
                    if rl:
                        entry["recipe"] = rl
                    fl = extract_fluids(be)
                    if fl:
                        entry["fluids"] = fl
                    lock = extract_lock(be)
                    if lock:
                        entry["locked_fluid"] = lock
                    items = extract_items(be)
                    if items:
                        entry["items"] = items
                    covers = extract_covers(be)
                    if covers:
                        entry["covers"] = covers
                    energy = extract_energy(be)
                    if energy:
                        entry["energy"] = energy
                    # Super Chest trzyma jeden typ przedmiotu plus licznik
                    stored = be.get("stored")
                    if isinstance(stored, dict) and stored.get("id") \
                            and stored["id"] != "minecraft:air":
                        entry["stored"] = short_id(stored["id"])
                        entry["storedAmount"] = be.get("storedAmount", 0)
                    item_lock = extract_item_lock(be)
                    if item_lock:
                        entry["lockedItem"] = item_lock
                    for flag in ("autoPull", "isDistinct", "workingEnabled",
                                 "batchEnabled", "isVoiding", "autoOutputFluids",
                                 "outputFacingFluids", "voidingMode"):
                        if flag in be and isinstance(be[flag], (int, str)):
                            entry[flag] = be[flag]

                    result[cat].append(entry)

                elif ns == "fluxnetworks":
                    # Flux Networks: energia siedzi wprost w blokach magazynowych
                    # (pole "energy"), a networkID wiaze je w siec. "limit" to
                    # limit PRZESYLU, nie pojemnosc - nie myl jednego z drugim.
                    entry = {"type": sid, "pos": [x, y, z],
                             "net": be.get("networkID", -1)}
                    for f in ("energy", "limit", "priority", "buffer",
                              "disableLimit", "surgeMode"):
                        v = be.get(f)
                        if isinstance(v, (int, float)):
                            entry[f] = v
                    nm = be.get("customName")
                    if nm:
                        entry["name"] = str(nm)
                    result["flux"].append(entry)

                elif include_other:
                    # Catch-all: kazde pozostale block entity, samym typem i pozycja.
                    # Bez tego mapa pokazuje maszyny wiszace w prozni - sciany,
                    # szuflady i instalacje Create tez sa block entities.
                    if ns not in INTERESTING_OTHER:
                        entry = {"ns": ns, "type": sid, "pos": [x, y, z]}
                        # Szuflady Functional Storage to jedyna kopia tych
                        # danych - w sieci ME czesc z nich nie jest widoczna.
                        drawer = extract_drawer(be)
                        if drawer:
                            entry["drawer"] = drawer
                        if be.get("isVoid") is not None:
                            entry["isVoid"] = be.get("isVoid")
                        result["other"].append(entry)
                        continue

                if include_ae2 and (ns in INTERESTING_OTHER):
                    if sid == "cable_bus":
                        parts = extract_cable_parts(be, with_patterns)
                        if parts:
                            result["ae2_parts"].append({"pos": [x, y, z], "parts": parts})
                    elif sid == "assembler_matrix_pattern":
                        pats = extract_patterns(be)
                        if pats:
                            entry = {"pos": [x, y, z], "pattern_count": len(pats)}
                            if with_patterns:
                                entry["patterns"] = pats
                            result["assembler_matrix"].append(entry)
                    elif ("pattern_provider" in sid or "interface" in sid
                            or "buffer" in sid or "drive" in sid
                            or sid in ("chest", "io_port", "cell_workbench")):
                        entry = {"type": sid, "pos": [x, y, z]}
                        cells = extract_storage_cells(be)
                        if cells:
                            result["me_cells"].append({
                                "type": sid,
                                "pos": [x, y, z],
                                "cells": cells,
                            })
                            entry["cell_count"] = len(cells)
                        for f in AE2_PART_FIELDS:
                            if f in be and isinstance(be[f], (int, str)):
                                entry[f] = be[f]
                        ups = extract_upgrades(be)
                        if ups:
                            entry["upgrades"] = ups
                        cfg = extract_ae2_config(be)
                        if cfg:
                            entry.update(cfg)
                        pats = extract_patterns(be)
                        if pats:
                            entry["pattern_count"] = len(pats)
                            if with_patterns:
                                entry["patterns"] = pats
                        result["ae2_parts"].append(entry)

    result["_counts"] = dict(sorted(counts.items(), key=lambda kv: -kv[1]))
    result["_scanned_chunks"] = scanned_chunks
    return result


# ---------------------------------------------------------------------- main


# ---------------------------------------------------------------- questy
# Postep FTB Quests: plik druzyny w <world>/ftbquests/<uuid>.snbt plus
# definicje rozdzialow z config/ftbquests/quests/chapters/*.snbt.

def q_blocks(text, key):
    """Zwraca top-levelowe bloki {...} z listy key: [ ... ]."""
    m = re.search(re.escape(key) + r'\s*:\s*\[', text)
    if not m:
        return []
    i = m.end(); depth = 0; start = None; out = []
    while i < len(text):
        ch = text[i]
        if ch == '"':
            i += 1
            while i < len(text) and text[i] != '"':
                i += 2 if text[i] == '\\' else 1
        elif ch == '{':
            if depth == 0:
                start = i
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0:
                out.append(text[start:i + 1])
        elif ch == ']' and depth == 0:
            break
        i += 1
    return out


def q_str(block, key):
    m = re.search(re.escape(key) + r'\s*:\s*"([^"]*)"', block)
    return m.group(1) if m else None


def load_lang(chapters_dir):
    """Szuka en_us.json lokalizatora questow w drzewie paczki nad config/."""
    d = os.path.abspath(chapters_dir)
    for _ in range(6):
        d = os.path.dirname(d)
        cand = os.path.join(d, "kubejs", "assets", "ftbquestlocalizer", "lang", "en_us.json")
        if os.path.isfile(cand):
            try:
                return json.load(open(cand, encoding="utf-8"))
            except Exception:
                return {}
    return {}


def q_resolve(text, lang):
    if not text:
        return text
    m = re.fullmatch(r"\{([^}]+)\}", text.strip())
    if m:
        return lang.get(m.group(1), text)
    return text


def parse_chapters(chapters_dir):
    quests = []
    for fn in sorted(os.listdir(chapters_dir)):
        if not fn.endswith('.snbt'):
            continue
        txt = open(os.path.join(chapters_dir, fn), encoding='utf-8', errors='ignore').read()
        chapter = q_str(txt[:400], 'filename') or fn[:-5]
        for qb in q_blocks(txt, 'quests'):
            qid = q_str(qb, 'id')
            if not qid:
                continue
            deps = re.findall(r'"([0-9A-F]{16})"', (re.search(r'dependencies\s*:\s*\[([^\]]*)\]', qb) or type('', (), {'group': lambda s, i: ''})()).group(1))
            tasks = []
            labels = []
            for tb in q_blocks(qb, 'tasks'):
                tid = q_str(tb, 'id')
                if tid:
                    tasks.append(tid)
                # Kolejnosc ma znaczenie: 'type' to ostatnia deska ratunku, bo
                # dla wiekszosci zadan jest po prostu "item" i nic nie mowi.
                lab = (q_str(tb, 'item') or q_str(tb, 'fluid') or q_str(tb, 'tag')
                       or q_str(tb, 'title'))
                if not lab:
                    # zadanie z lista przedmiotow zamiast pojedynczego
                    m = re.search(r'items\s*:\s*\[([^\]]*)\]', tb)
                    if m:
                        ids = re.findall(r'"([a-z0-9_.]+:[a-z0-9_/.]+)"', m.group(1))
                        if ids:
                            lab = ids[0]
                if not lab:
                    t = q_str(tb, 'type')
                    if t and t not in ('item', 'checkmark', 'observation'):
                        lab = t
                if lab:
                    lab = lab.split(':')[-1]
                    if lab not in labels:
                        labels.append(lab)
            title = q_str(qb, 'title')
            subtitle = q_str(qb, 'subtitle')
            icon = q_str(qb, 'icon')
            name = title or subtitle
            if not name:
                name = ', '.join(labels[:3]) if labels else (
                    (icon or '').split(':')[-1] or qid)
            quests.append({'chapter': chapter, 'id': qid, 'deps': deps,
                           'tasks': tasks, 'title': title, 'subtitle': subtitle,
                           'items': labels[:4], 'label': name})
    return quests


def read_progress(world_dir):
    """Zwraca (nazwa_druzyny, zbior ukonczonych taskow) dla najbardziej zaawansowanej druzyny."""
    d = os.path.join(world_dir, 'ftbquests')
    if not os.path.isdir(d):
        return None, set()
    best = (None, set())
    for fn in os.listdir(d):
        if not fn.endswith('.snbt'):
            continue
        txt = open(os.path.join(d, fn), encoding='utf-8', errors='ignore').read()
        if 'task_progress' not in txt:
            continue
        done = set(re.findall(r'([0-9A-F]{16})\s*:\s*\d+L', txt))
        if len(done) > len(best[1]):
            best = (q_str(txt[:400], 'name') or fn[:-5], done)
    return best


def build_quests(world_dir, chapters_dir, max_available=400):
    quests = parse_chapters(chapters_dir)
    lang = load_lang(chapters_dir)
    for q in quests:
        q['items'] = [q_resolve(it, lang) for it in q['items']]
        q['label'] = q_resolve(q['label'], lang)
        # tytul moze byc kluczem, ktorego nie ma w lang - wtedy wracamy do przedmiotow
        if q['label'].startswith('{') and q['items']:
            q['label'] = ', '.join(q['items'][:3])
        # kody formatowania Minecrafta (paragraf + znak) tylko zasmiecaja JSON
        q['label'] = re.sub(r'§.', '', q['label'])
        q['items'] = [re.sub(r'§.', '', it) for it in q['items']]
    team, done = read_progress(world_dir)
    if not quests:
        return None
    qdone = {}
    for q in quests:
        qdone[q['id']] = bool(q['tasks']) and all(t in done for t in q['tasks'])
    chapters = {}
    for q in quests:
        c = chapters.setdefault(q['chapter'], {'done': 0, 'total': 0})
        c['total'] += 1
        if qdone[q['id']]:
            c['done'] += 1
    for c in chapters.values():
        c['pct'] = round(100.0 * c['done'] / c['total'], 1) if c['total'] else 0.0
    avail = []
    for q in quests:
        if qdone[q['id']]:
            continue
        if all(qdone.get(d, False) for d in q['deps']):
            entry = {'chapter': q['chapter'], 'id': q['id'], 'quest': q['label']}
            if q['items']:
                entry['items'] = q['items']
            avail.append(entry)
    return {'team': team, 'tasks_done': len(done),
            'quests_total': len(quests),
            'quests_done': sum(1 for v in qdone.values() if v),
            'chapters': dict(sorted(chapters.items(), key=lambda kv: -kv[1]['pct'])),
            'available': avail[:max_available],
            'available_total': len(avail)}


def parse_center(s):
    try:
        parts = [int(p.strip()) for p in s.split(",")]
    except ValueError:
        raise argparse.ArgumentTypeError("oczekiwano 'x,y,z' z liczb calkowitych")
    if len(parts) != 3:
        raise argparse.ArgumentTypeError("oczekiwano trzech wartosci: x,y,z")
    return tuple(parts)


def main():
    ap = argparse.ArgumentParser(
        description="Eksport stanu fabryki GregTech/AE2 z zapisu swiata do JSON.")
    ap.add_argument("world", help="folder swiata (ten z podfolderem 'region')")
    ap.add_argument("-o", "--out", default="startech_state.json",
                    help="plik wyjsciowy (domyslnie startech_state.json)")
    ap.add_argument("--near", type=parse_center, metavar="X,Y,Z",
                    help="ogranicz do okolicy tych koordynatow")
    ap.add_argument("--radius", type=int, default=64,
                    help="promien przy --near, w blokach (domyslnie 64)")
    ap.add_argument("--no-ae2", action="store_true",
                    help="pomin komponenty AE2 (mniejszy plik)")
    ap.add_argument("--no-other", action="store_true",
                    help="pomin pozostale block entities (Create, framedblocks, szuflady...)")
    ap.add_argument("--patterns", action="store_true",
                    help="dolacz pelna tresc patternow AE2 (skladniki i produkty)")
    ap.add_argument("--quests", action="store_true",
                    help="dolacz postep w FTB Quests (rozdzialy i odblokowane questy)")
    ap.add_argument("--quests-config", metavar="DIR",
                    help="folder chapters/ paczki (domyslnie <world>/../config/ftbquests/quests/chapters)")
    ap.add_argument("--pretty", action="store_true",
                    help="czytelne formatowanie JSON (wiekszy plik)")
    ap.add_argument("--quiet", action="store_true",
                    help="bez komunikatow postepu")
    args = ap.parse_args()

    verbose = not args.quiet
    if verbose:
        print("Skanuje swiat: %s" % args.world, file=sys.stderr)

    data = collect(
        args.world,
        center=args.near,
        radius=args.radius if args.near else None,
        include_ae2=not args.no_ae2,
        with_patterns=args.patterns,
        include_other=not args.no_other,
        verbose=verbose,
    )

    data["exported_at"] = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    data["world_path"] = os.path.abspath(args.world)

    if args.quests:
        chdir = args.quests_config or os.path.join(
            os.path.abspath(args.world), os.pardir,
            "config", "ftbquests", "quests", "chapters")
        try:
            q = build_quests(args.world, chdir)
            if q:
                data["quests"] = q
                if verbose:
                    print("  questy:     %d/%d (druzyna %s)" % (
                        q["quests_done"], q["quests_total"], q["team"]), file=sys.stderr)
            elif verbose:
                print("  questy:     brak definicji w %s" % chdir, file=sys.stderr)
        except Exception as exc:
            if verbose:
                print("  questy:     blad odczytu (%s)" % exc, file=sys.stderr)

    tmp = args.out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        if args.pretty:
            json.dump(data, f, ensure_ascii=False, indent=2)
        else:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, args.out)  # atomowy zapis - czytelnik nigdy nie zobaczy polowy pliku

    size_kb = os.path.getsize(args.out) / 1024.0
    if verbose:
        print("", file=sys.stderr)
        print("Zapisano: %s (%.1f KB)" % (args.out, size_kb), file=sys.stderr)
        print("  maszyny:    %d" % len(data["machines"]), file=sys.stderr)
        print("  hatche:     %d" % len(data["hatches"]), file=sys.stderr)
        print("  tanki:      %d" % len(data["tanks"]), file=sys.stderr)
        print("  czesci AE2: %d" % len(data["ae2_parts"]), file=sys.stderr)
        nc = sum(len(e.get("covers") or [])
                 for k in ("machines", "hatches", "tanks") for e in data[k])
        if nc:
            print("  covery:     %d" % nc, file=sys.stderr)
        am = data.get("assembler_matrix") or []
        if am:
            print("  matryca:    %d patternow w %d blokach" % (
                sum(e.get("pattern_count", 0) for e in am), len(am)), file=sys.stderr)
        ot = data.get("other") or []
        if ot:
            nsc = {}
            for e in ot:
                nsc[e["ns"]] = nsc.get(e["ns"], 0) + 1
            top = sorted(nsc.items(), key=lambda kv: -kv[1])[:5]
            print("  inne bloki: %d (%s)" % (
                len(ot), ", ".join("%s %d" % t for t in top)), file=sys.stderr)

        fx = data.get("flux") or []
        if fx:
            nets = {}
            for e in fx:
                n = nets.setdefault(e.get("net", -1), {"fe": 0, "n": 0, "name": ""})
                n["fe"] += int(e.get("energy", 0) or 0)
                n["n"] += 1
                if e.get("type") == "flux_controller" and e.get("name"):
                    n["name"] = e["name"]
            # Flux Networks trzyma FE, nie EU. GTCEu przelicza 4 FE = 1 EU
            # (gtceu.yaml: feToEuRatio/euToFeRatio = 4; fluxnetworks-common.toml:
            # "4 FE = 1 GTEU, not configurable"). Ten podpis mowil wczesniej "EU"
            # o wartosci w FE i przez to zawyzal bufor czterokrotnie.
            for nid, n in sorted(nets.items()):
                print("  flux #%-3s  %s blokow, %s FE = %s EU %s" % (
                    nid, n["n"], "{:,}".format(n["fe"]),
                    "{:,}".format(n["fe"] // 4),
                    ('"%s"' % n["name"]) if n["name"] else ""), file=sys.stderr)

        mc = data.get("me_cells") or []
        if mc:
            ncells = sum(len(e.get("cells") or []) for e in mc)
            nentries = sum(len(c.get("contents") or [])
                           for e in mc for c in (e.get("cells") or []))
            print("  komorki ME: %d w %d blokach, %d pozycji" % (
                ncells, len(mc), nentries), file=sys.stderr)


if __name__ == "__main__":
    main()
