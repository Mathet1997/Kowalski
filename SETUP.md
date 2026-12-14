# Setting Kowalski up on your own server

Kowalski is three moving parts. You can run the first one alone and still get
something useful; the other two are optional and off by default.

| Part | What it is | Needed? |
|---|---|---|
| `server_scripts/kowalski.js` | KubeJS script: the commands, the books, the memory | yes |
| `tools/` | factory exporter, triggered by `!export` in chat | for analysis |
| `watcher/` | bridge to Claude, **off by default** | only if you want it |

## Requirements

- Minecraft 1.20.1, Forge 47.x, KubeJS installed (the Star Technology pack has it)
- shell access to the machine running the server
- for the exporter: Python 3, and RCON enabled **on localhost only**
- for the bridge: the Claude CLI and your own Anthropic account. Kowalski ships
  no credentials — you bring your own or the bridge simply stays off.

## 1. The script (this alone already works)

Copy `server_scripts/kowalski.js` into your instance:

    <instance>/kubejs/server_scripts/kowalski.js

Copy the contents of `config/` into:

    <instance>/config/kowalski/

except `kowalski-wiedza.json`, which goes one level up, into
`<instance>/config/`.

Make the exchange folder writable by both the server user and yourself:

    sudo setfacl -Rm u:YOU:rwX,u:SERVERUSER:rwX,d:u:YOU:rwX,d:u:SERVERUSER:rwX \
         <instance>/config/kowalski

Then in game:

    /reload
    /kowalski wiedza

If it reports the knowledge file, you're done. KubeJS resolves paths from the
instance directory, not from `kubejs/` — that trips people up.

### Make it yours

The personal commands are locked to the names in
`<instance>/config/kowalski/dostep.json`:

    {"gracze": ["yourname", "someoneelse"]}

Edit the file and `/reload`; no code change needed.

Everything else (`pokaz`, `dalej`) stays open to everyone.

### Point it at your world

    /kowalski zapamietaj <x y z>     # anchor and landmarks - x y z, not x z y
    /kowalski pulpit <x y z>         # lectern that holds the diary
    /kowalski biblioteka <x y z>     # bookshelf for the volumes
    /kowalski lista tablica <x y z>  # a create:clipboard, nothing else

## 2. The exporter (optional)

`tools/export_watch.sh` watches the server log and reacts to `!export` typed in
chat. It calls two files that are **not in this repo**, because they are tied to
one pack and one world:

- `tools/startech_export.py` — walks block entities, writes `stan.json`
- `kubejs/server_scripts/me_export.js` — dumps the ME network

If you came here from that server, copy them across. If not, you'll need to
write your own, or skip this part — the script works without it.

Edit the paths at the top of `export_watch.sh` before running. It needs RCON;
keep that port bound to localhost and **never expose it through a tunnel**.

## 3. The bridge to Claude (optional, off by default)

This is the part that sends data off the machine, so it ships disabled.

There is no visible command for it. Copy `config/klucz.example.json` to
`<instance>/config/kowalski/klucz.json`, put your own passphrase in it, and
type that passphrase as the body of a question to flip the switch:

    /kowalski zapytaj <passphrase>

While `KW_MOST` is false, `/kowalski zapytaj` never writes a question file.
Instead it searches the archive and answers from your own volumes, so the
command stays useful with nothing leaving the machine.

To run it:

    cp watcher/kowalski-watcher.sh ~/claude/
    chmod 700 ~/claude/kowalski-watcher.sh
    nohup ~/claude/kowalski-watcher.sh &

Set `KW_CLAUDE` if your CLI lives somewhere unusual. `LIMIT_DZIEN` caps daily
calls. The watcher runs Claude with `--allowed-tools "Read,Grep,Glob"`, so it
can read your notes and nothing else — it cannot write files or run commands.

Before you turn this on, read the "What leaves the server" section of the
README, and tell the people you play with.

## Things that will bite you

- **FileZilla strips the execute bit.** `chmod 700` after every upload of a
  `.sh`, or you get exit 126.
- **Files written by the server belong to the server user.** Without the ACLs
  above you get `PermissionError` on the exchange files.
- **`setfacl -Rm u:x:rw` on a directory removes its `x`.** Use `rwX`.
- **Don't open the RCON port to the internet.** Localhost only.
- **Claude Code can leave a sudoers file behind.** Check
  `/etc/sudoers.d/` after sessions and clean up.
