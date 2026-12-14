#!/usr/bin/env python3
"""
mc_say - wysyla wiadomosc na czat serwera Minecraft przez RCON.

Czesc projektu ClaudeMC. Uzywa wylacznie biblioteki standardowej.

Uzycie:
    python3 mc_say.py "tresc wiadomosci"
    python3 mc_say.py --cmd "list"

Konfiguracja przez zmienne srodowiskowe albo argumenty:
    RCON_HOST  (domyslnie 127.0.0.1)
    RCON_PORT  (domyslnie 25575)
    RCON_PASS  (wymagane)

Jesli zmiennych nie ma w srodowisku, skrypt czyta .rcon_env lezacy obok siebie.

Kod wyjscia 0 przy powodzeniu, 1 przy bledzie. Nigdy nie rzuca wyjatkiem
na zewnatrz, zeby nie wywalic skryptu, ktory go wola.
"""

import os
import socket
import struct
import sys

TYPE_AUTH = 3
TYPE_AUTH_RESPONSE = 2
TYPE_COMMAND = 2
TYPE_RESPONSE = 0


def _pack(req_id, req_type, body):
    payload = struct.pack("<ii", req_id, req_type) + body.encode("utf-8") + b"\x00\x00"
    return struct.pack("<i", len(payload)) + payload


def _recv_exact(sock, n):
    buf = b""
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise ConnectionError("polaczenie zamkniete w trakcie odbioru")
        buf += chunk
    return buf


def _read(sock):
    (length,) = struct.unpack("<i", _recv_exact(sock, 4))
    payload = _recv_exact(sock, length)
    req_id, req_type = struct.unpack("<ii", payload[:8])
    body = payload[8:-2].decode("utf-8", errors="replace")
    return req_id, req_type, body


def rcon(command, host="127.0.0.1", port=25575, password="", timeout=5.0):
    """Wykonuje komende na serwerze. Zwraca odpowiedz serwera jako tekst."""
    with socket.create_connection((host, port), timeout=timeout) as sock:
        sock.sendall(_pack(1, TYPE_AUTH, password))
        req_id, _, _ = _read(sock)
        if req_id == -1:
            raise PermissionError("RCON odrzucil haslo")
        sock.sendall(_pack(2, TYPE_COMMAND, command))
        _, _, body = _read(sock)
        return body


def say(message, **kw):
    """Wysyla wiadomosc na czat. Lamie dlugie teksty na linie."""
    out = []
    for line in str(message).splitlines() or [""]:
        line = line.strip()
        if not line:
            continue
        # serwer tnie bardzo dlugie komendy, wiec dzielimy po 230 znakach
        while line:
            out.append(rcon("say " + line[:230], **kw))
            line = line[230:]
    return "\n".join(out)


def load_rcon_env(path=None):
    """Czyta .rcon_env lezacy obok tego skryptu: proste KLUCZ=wartosc.

    Zmienne srodowiskowe maja pierwszenstwo. Dzieki temu mc_say.py dziala
    zarowno wywolany recznie, jak i z export_watch.sh, ktory sam robi
    `source .rcon_env` przed wywolaniem.
    """
    if path is None:
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".rcon_env")
    out = {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip().strip("'\"")
    except (IOError, OSError):
        pass
    return out


def main():
    args = sys.argv[1:]
    as_command = False
    if args and args[0] == "--cmd":
        as_command = True
        args = args[1:]
    if not args:
        print("uzycie: mc_say.py [--cmd] \"tresc\"", file=sys.stderr)
        return 1

    text = " ".join(args)

    env = load_rcon_env()
    cfg = dict(
        host=os.environ.get("RCON_HOST") or env.get("RCON_HOST", "127.0.0.1"),
        port=int(os.environ.get("RCON_PORT") or env.get("RCON_PORT", "25575")),
        password=os.environ.get("RCON_PASS") or env.get("RCON_PASS", ""),
    )
    if not cfg["password"]:
        print("mc_say: brak RCON_PASS (ani w srodowisku, ani w .rcon_env obok skryptu)",
              file=sys.stderr)
        return 1

    try:
        resp = rcon(text, **cfg) if as_command else say(text, **cfg)
        if resp.strip():
            print(resp)
        return 0
    except Exception as exc:
        print("mc_say: %s" % exc, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
