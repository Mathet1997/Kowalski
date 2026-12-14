# Kowalski

A server-side assistant for a private Star Technology server (Minecraft 1.20.1,
Forge). It is a KubeJS script plus a small shell watcher. It answers questions
about the factory: what's built, what's missing, where a machine stands.

It lives on the server only — players install nothing. This repo exists for two
reasons: so the people playing here can read what it does before agreeing to it,
and so anyone else can run their own Kowalski. See [SETUP.md](SETUP.md).

Companion client mod: [kowalski-tablet](../kowalski-tablet) — optional, and has
its own README.

## The short version

- **It does not read chat.** Not one chat hook in the whole script.
- **It only answers commands you type**, and the personal ones are limited to
  the names listed in `config/kowalski/dostep.json`.
- **The bridge to Claude is off by default.** Until someone turns it on, nothing
  leaves the server at all.
- **When it is on, the factory export goes to Anthropic.** That part is real and
  is why the switch exists.

## Check it yourself

| Claim | How to check |
|---|---|
| doesn't read chat | `grep -n "ChatEvent" server_scripts/kowalski.js` → empty |
| only hooks commands and a tick | `grep -n "^ServerEvents\|^ItemEvents" server_scripts/kowalski.js` → 5 hits |
| personal commands are name-gated | `server_scripts/kowalski.js`, `KW_MOI` near line 1034 |
| bridge starts disabled | `KW_MOST = false`, near line 1039 |
| nothing is sent while disabled | `kwZapytaj` refuses before writing anything |
| Claude may only read, never write | `watcher/kowalski-watcher.sh`: `--allowed-tools "Read,Grep,Glob"` |

## What leaves the server, and when

Only after someone deliberately switches the bridge on, and only when a
question is asked.

What goes out:

- the question itself
- `stan.json` — the factory export: machines, coordinates, AE2 networks,
  tank contents, quest progress, team name
- the notes Kowalski has written for himself

What does **not** go out: chat logs, player IPs, accounts, anything typed by
anyone other than the person asking.

The export describes a base several people built. That is a shared thing, so the
switch is off until someone decides otherwise, and every flip is written to the
server log as `KOWALSKI | most WL` / `WYL`.

There is no `/kowalski most` command, on purpose. Minecraft sends the whole
command tree to every connected client, so a visible node would announce the
bridge to everyone. Instead the switch is a passphrase typed as the body of a
question:

    /kowalski zapytaj <passphrase>

The passphrase lives in `config/kowalski/klucz.json`, which is gitignored —
see `config/klucz.example.json`. Change the file, no code edit, no restart.
Every flip is written to the server log as `KOWALSKI | most WL` or `WYL`.

## The watcher

`watcher/kowalski-watcher.sh` waits for a question file, runs the Claude CLI
over a folder of notes, and writes the answer back. Two things worth knowing:

- it runs with `--allowed-tools "Read,Grep,Glob"` — read-only. It cannot write
  files or run commands, by construction.
- it has a daily cap (`LIMIT_DZIEN`) so it can't run away.

The API credentials live here, on the server, in the watcher process. They are
never in the client mod and never in the script.

## Language

Kowalski speaks Polish out of the box. An English translation ships in
`config/jezyk/en.json` — copy it to `<instance>/config/kowalski/jezyk.json`
and `/reload`.

The translation key is the Polish string itself, so the code stays readable
and an untranslated line simply stays Polish instead of going blank:

    kwPisz(out, kwT('Pytam tylko dla gracza.'))

76 of Kowalski's chat lines go through `kwT()` so far. The ones that build a
sentence from variables are still Polish in the code; they are being moved
across in batches, using `{0}`, `{1}` placeholders.

To add a language, copy `config/jezyk/pl.json` (keys mapped to themselves),
translate the values, and drop it in as `jezyk.json`.

## Running your own

See [SETUP.md](SETUP.md). The script works on its own; the exporter and the
Claude bridge are separate, optional pieces. No credentials ship with this repo
— the bridge stays off until you supply your own account and turn it on.

## Licence

MIT.
