#!/usr/bin/env bash
# Restart watchera Kowalskiego.
#   ~/claude/kw-restart.sh          - ubij i puscz od nowa
#   ~/claude/kw-restart.sh nowy     - najpierw wez swiezy skrypt z ~/
set -u
D="$HOME/claude"

if [ "${1:-}" = "nowy" ] && [ -f "$HOME/kowalski-watcher.sh" ]; then
    cp "$HOME/kowalski-watcher.sh" "$D/" && chmod 700 "$D/kowalski-watcher.sh"
    echo "podmieniony: $(stat -c %s "$D/kowalski-watcher.sh") bajtow"
fi

pkill -f kowalski-watcher.sh && echo "stary ubity"
sleep 1
nohup "$D/kowalski-watcher.sh" >/dev/null 2>&1 &
disown
sleep 1
if pgrep -f kowalski-watcher.sh >/dev/null; then
    echo "chodzi (pid $(pgrep -f kowalski-watcher.sh | head -1))"
else
    echo "NIE WSTAL - powod:"; tail -3 "$D/watcher.log"
fi
