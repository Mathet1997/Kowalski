# Kowalski

A server-side assistant for a private Star Technology server (Minecraft 1.20.1,
Forge). It is a KubeJS script plus a small shell watcher. It answers questions
about the factory: what's built, what's missing, where a machine stands.

It lives on the server only — players install nothing. This repo exists for two
reasons: so the people playing here can read what it does before agreeing to it,
and so anyone else can run their own Kowalski. See [SETUP.md](SETUP.md).

Companion client mod: [kowalski-tablet](https://github.com/Mathet1997/kowalski-tablet) — optional, and has
its own README.

## What he actually does

Kowalski is not a chatbot bolted onto a server. He keeps notes, and the notes
are physical objects in the world.

**He writes a diary.** A lectern somewhere on your island holds a written book.
Every question he answers becomes a chapter, in order. When a book fills up he
starts volume two under the same title.

**He keeps a library.** Volumes are grouped by subject — "europium and fusion",
"base layout", "AE2 subnets" — and live on a bookshelf. Ask him about something
and he physically swaps books: the old volume goes back in its slot, the
relevant one comes out and lands on the lectern. The empty slot shows you what
he's reading.

**He reads the factory.** An exporter walks every block entity and writes
`stan.json`: machines and their recipe status, hatches, tanks, AE2 networks,
patterns, quest progress. He answers from that file rather than guessing — and
he knows the difference between "you have none in storage" and "there's no
pattern for it anywhere", which are not the same sentence.

**He keeps a to-do list.** Things worth doing end up on a Create clipboard
hanging on your wall, as shorthand rather than sentences.

A few of the commands:

    /kowalski pokaz            what the factory is doing right now
    /kowalski sieci            find AE2 subnets and what's stranded in them
    /kowalski pamietnik        the diary
    /kowalski tomy             list the volumes he's written
    /kowalski zapamietaj       remember a place by name
    /kowalski zapytaj <...>    ask a real question (needs the bridge on)
    /kowalski most             bridge state - off by default

## The short version

- **It does not read chat.** Not one chat hook in the whole script.
- **It only answers commands you type**, and the ones that matter are limited
  to a single player name.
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

Only after someone runs `/kowalski most wl`, and only when a question is asked.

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

    /kowalski most        # current state
    /kowalski most wl     # enable, deliberately
    /kowalski most wyl    # disable

## The watcher

`watcher/kowalski-watcher.sh` waits for a question file, runs the Claude CLI
over a folder of notes, and writes the answer back. Two things worth knowing:

- it runs with `--allowed-tools "Read,Grep,Glob"` — read-only. It cannot write
  files or run commands, by construction.
- it has a daily cap (`LIMIT_DZIEN`) so it can't run away.

The API credentials live here, on the server, in the watcher process. They are
never in the client mod and never in the script.

## Running your own

See [SETUP.md](SETUP.md). The script works on its own; the exporter and the
Claude bridge are separate, optional pieces. No credentials ship with this repo
— the bridge stays off until you supply your own account and turn it on.

## Licence

MIT.
