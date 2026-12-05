#!/bin/bash
#
# export_watch.sh - nasluchuje logu serwera i uruchamia eksport stanu na zadanie z gry.
#
# Reaguje na slowo-klucz wpisane na czacie przez gracza ALBO wypisane przez
# command block (/say). Po wykryciu:
#   1. prosi serwer o zrzut sieci ME (komenda /meexport przez RCON)
#   2. uruchamia startech_export.py
#   3. opcjonalnie wypycha wynik do repo
#   4. melduje postep z powrotem na czat w grze
#
# Uruchomienie:
#   chmod +x export_watch.sh
#   ./export_watch.sh                 # na pierwszym planie, do testow
#   nohup ./export_watch.sh &         # w tle
#
# Zatrzymanie:
#   pkill -f export_watch.sh
#
# UWAGA: bash parsuje funkcje przy starcie skryptu. Po kazdej zmianie tego
# pliku trzeba watchdoga ubic i uruchomic ponownie - samo zapisanie nie wystarczy.
#

set -u

# ----------------------------------------------------------------- ustawienia

MC="/home/amp/.ampdata/instances/StarTech01/Minecraft"
LOG="$MC/logs/latest.log"
SCRIPT="$MC/tools/startech_export.py"
OUT="$MC/tools/stan.json"

# Zrzut sieci ME robiony przez skrypt KubeJS (me_export.js).
# Kotwica: dowolny blok podpiety do sieci - tu pierscien kontrolerow.
ME_JSON="$MC/claudemc/me_network.json"
ME_ANCHOR="-12 65 -97"

# Slowo-klucz. Dziala i na czacie gracza, i w /say z command blocka.
TRIGGER="!export"

# Minimalny odstep miedzy eksportami (sekundy). Chroni przed seria
# wywolan, gdy ktos spamuje przyciskiem.
COOLDOWN=30

# Wlasciciel pliku wynikowego - pod tym userem chodzi FTP.
OWNER="amp:amp"

# Opcjonalnie: wypchnij wynik do repo po eksporcie (pusty = nie rob nic).
# Podaj sciezke do katalogu repo.
#
# ODTWORZONE 2026-11-07: oryginal skasowany przy porzadkach w tools/.
# Sciezka wzieta z listingu katalogu (tools/repo) - SPRAWDZIC, czy sie zgadza:
#     ls "$MC/tools/repo/.git" && git -C "$MC/tools/repo" remote -v
REPO="$MC/tools/repo"

# --------------------------------------------------------------------- RCON
#
# Haslo NIE siedzi w tym pliku. Trzymamy je w osobnym .rcon_env obok skryptu,
# zeby mozna bylo wrzucic export_watch.sh do repo bez wycieku.
#
# Zawartosc .rcon_env (chmod 600, wlasciciel amp):
#
#     RCON_HOST=127.0.0.1
#     RCON_PORT=25575
#     RCON_PASS=...
#
# Wygenerowanie nowego hasla:  openssl rand -base64 24
# Potem to samo haslo wpisac w rcon.password w server.properties i zrestartowac.
#
# Port 25575 ma zostac na localhoscie - nie dodawaj go do tunelu playit.gg.

RCON_ENV="$(dirname "${BASH_SOURCE[0]}")/.rcon_env"
if [[ -f "$RCON_ENV" ]]; then
    # shellcheck disable=SC1090
    set -a; source "$RCON_ENV"; set +a
fi

# -------------------------------------------------------------------- logika

last_run=0

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"
}

# Wiadomosc na czat w grze. Cicho nie robi nic, jesli RCON nie jest ustawiony.
say() {
    [[ -n "${RCON_PASS:-}" ]] || return 0
    python3 "$MC/tools/mc_say.py" "$*" >/dev/null 2>&1 || true
}

# Dowolna komenda przez RCON. Zwraca 1, gdy RCON nieskonfigurowany.
rcon_cmd() {
    [[ -n "${RCON_PASS:-}" ]] || return 1
    python3 "$MC/tools/mc_say.py" --cmd "$*" >/dev/null 2>&1
}

do_export() {
    local now
    now=$(date +%s)

    if (( now - last_run < COOLDOWN )); then
        log "pominieto - ostatni eksport $((now - last_run))s temu (cooldown ${COOLDOWN}s)"
        return
    fi
    last_run=$now

    log "eksport startuje"
    say "[ClaudeMC] eksport startuje"

    # Zrzut sieci ME. Niepowodzenie nie przerywa calosci - skan plikow
    # dziala niezaleznie, a me_network.json jest dodatkiem.
    if rcon_cmd "meexport $ME_ANCHOR"; then
        sleep 1
        if [[ -f "$ME_JSON" ]]; then
            log "siec ME: $(du -h "$ME_JSON" | cut -f1)"
        else
            log "siec ME: komenda przeszla, ale brak $ME_JSON"
        fi
    else
        log "siec ME: pominieto (RCON nieskonfigurowany lub komenda niedostepna)"
    fi

    # Zrzut swiata na dysk PRZED skanem. Eksporter czyta pliki regionow (.mca),
    # a serwer splukuje chunki dopiero przy autosave - bez tego stan.json
    # pokazuje stan sprzed kilku minut. "flush" wymusza zapis synchroniczny.
    if rcon_cmd "save-all flush"; then
        sleep 3
        log "save-all flush: zrobiony"
    else
        log "save-all flush: POMINIETY (brak RCON) - dane moga byc nieswieze"
    fi

    if ! python3 "$SCRIPT" "$MC/world" -o "$OUT" --pretty --quests --patterns --quiet; then
        log "BLAD: eksport sie nie powiodl"
        say "[ClaudeMC] BLAD eksportu - sprawdz log watchdoga"
        return
    fi

    chown "$OWNER" "$OUT" 2>/dev/null || true

    local size
    size=$(du -h "$OUT" | cut -f1)
    log "gotowe: $OUT ($size)"
    say "[ClaudeMC] gotowe, $size"

    if [[ -n "$REPO" && -d "$REPO/.git" ]]; then
        cp "$OUT" "$REPO/" || true
        [[ -f "$ME_JSON" ]] && cp "$ME_JSON" "$REPO/" || true

        # Skrot stanu do historia/. Musi byc PRZED git add, zeby zalapal sie
        # na ten sam commit - osobny push nie jest potrzebny. Pelny stan.json
        # jest nadpisywany przy kazdym eksporcie i przepada przy force-push,
        # wiec bez tych skrotow nie da sie policzyc zadnego tempa.
        # Niepowodzenie nie przerywa eksportu.
        if [[ -f "$MC/tools/startech_digest.py" ]]; then
            if python3 "$MC/tools/startech_digest.py" "$REPO" >/dev/null 2>&1; then
                log "skrot: zapisany"
            else
                log "skrot: BLAD (eksport i tak poszedl)"
            fi
        fi

        (
            cd "$REPO" || exit 1
            git add -A

            # Nadpisujemy jeden commit zamiast dopisywac nowe.
            # Repo ma wtedy staly rozmiar niezaleznie od liczby eksportow.
            if git rev-parse HEAD >/dev/null 2>&1; then
                git commit -q --amend -m "stan $(date -Iseconds)" 2>/dev/null || exit 0
                git push -q --force
            else
                git commit -q -m "stan $(date -Iseconds)" 2>/dev/null || exit 0
                git push -q -u origin HEAD
            fi

            log "wypchniete do repo"
        )
        say "[ClaudeMC] wypchniete do repo"
    fi
}

# ------------------------------------------------------------------ start

if [[ ! -f "$LOG" ]]; then
    echo "Nie znaleziono logu: $LOG" >&2
    exit 1
fi

if [[ ! -f "$SCRIPT" ]]; then
    echo "Nie znaleziono skryptu: $SCRIPT" >&2
    exit 1
fi

log "nasluchuje $LOG"
log "slowo-klucz: $TRIGGER"
if [[ -n "${RCON_PASS:-}" ]]; then
    log "RCON: skonfigurowany (${RCON_HOST:-127.0.0.1}:${RCON_PORT:-25575})"
else
    log "RCON: brak .rcon_env - bez meldunkow na czat i bez zrzutu sieci ME"
fi

# -F zamiast -f: przetrwa rotacje logu przy restarcie serwera.
# --line-buffered w grepie: reakcja natychmiastowa, bez czekania na bufor.
# Eksport cykliczny: w tle, obok nasluchu. 0 = wylaczony.
# Pierwszy przebieg po CO_ILE, zeby nie dublowac recznego !export przy starcie.
CO_ILE="${EXPORT_CO_ILE:-3600}"
if [[ "$CO_ILE" -gt 0 ]]; then
    log "eksport cykliczny co ${CO_ILE}s"
    (
        while sleep "$CO_ILE"; do
            if [[ -f "$MC/tools/.export-pauza" ]]; then
                log "cykliczny pominiety - jest .export-pauza"
                continue
            fi
            log "cykliczny"
            do_export
        done
    ) &
fi

tail -F -n 0 "$LOG" 2>/dev/null | grep --line-buffered -F "$TRIGGER" | while read -r line; do
    log "wykryto: ${line:0:120}"
    do_export
done
