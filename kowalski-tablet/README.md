# Kowalski Tablet

A client-side Minecraft 1.20.1 (Forge 47.x) mod. It adds one item that opens a
screen full of icons. Clicking an icon sends a chat command — exactly as if you
had typed it yourself. You add and edit the icons in game.

Built for a private Star Technology server, so we wouldn't have to type
`/kowalski ...` over and over.

*(Polish version: [README.pl.md](README.pl.md))*

## Why you're reading this

Because someone sent you a jar and you are right not to drop it into your client
on faith. You don't have to trust anyone — everything below lets you check for
yourself. The mod is **623 lines of Java across 7 files**. That's an hour of
reading, not a week.

## What this mod does NOT do

Every line below can be verified with a single `grep`:

| Doesn't do | How to check |
|---|---|
| no network connections | `grep -rn "URL\|Socket\|InetAddress\|http" src/main/java/` → empty |
| doesn't spawn processes | `grep -rn "Runtime\|ProcessBuilder\|exec(" src/main/java/` → empty |
| doesn't read your files | the only path in the code is `config/kowalskitablet.json` |
| doesn't collect data | it has nothing to send it with — see the first row |
| holds no API key | the key lives server-side; the mod doesn't know it exists |

## What it does

Three things, all visible in the source:

1. **Reads and writes one file** — `config/kowalskitablet.json`, your own icons.
   `Konfiguracja.java:52` is the path, lines 63-75 are the entire file I/O.
2. **Draws a screen** — `TabletScreen.java`, an ordinary Forge GUI.
3. **Sends chat commands** — two places in the whole codebase:
   `TabletScreen.java:225` and `TabletAskScreen.java:47`, both through
   `player.connection.sendCommand(...)`. That is the same path as typing a
   command on your keyboard. The mod cannot do anything you couldn't do yourself.

Commands come from your config, not from the code — if you put `/help` in an
icon, it sends `/help`.

## Build it yourself instead of trusting the jar

The safest route: don't use the jar you were sent.

    git clone <repo url>
    cd kowalski-tablet
    ./gradlew build

The jar lands in `build/libs/`. Requires JDK 17.

## What's inside the jar

Open it with any zip tool. You'll find compiled classes under
`pl/kowalski/tablet/`, 31 PNG icons at 64x64, two translation files and
`mods.toml`. Nothing else.

## Installing

Drop the jar into `mods/`. It is client-side — the server doesn't need it.
The item is called "Kowalski Tablet" and sits in the tools tab. Right-click
opens the screen, right-click an icon edits it, drag moves it.

The commands your icons send still have to exist on the server. Without the
Kowalski server script the mod will simply send a command the server
doesn't recognise.

## Licence

MIT — do what you like with it.
