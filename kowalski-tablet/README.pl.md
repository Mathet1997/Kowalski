# Tablet Kowalskiego

Mod klienta do Minecrafta 1.20.1 (Forge 47.x). Daje przedmiot, który otwiera
ekran z ikonami. Kliknięcie ikony wysyła komendę czatu — dokładnie tak, jakbyś
wpisał ją ręcznie. Ikony dodajesz i edytujesz sam, w grze.

Powstał do prywatnego serwera Star Technology, żeby nie wklepywać za każdym
razem `/kowalski ...`.

## Dlaczego to czytasz

Bo ktoś przysłał Ci jara i słusznie nie chcesz go wrzucać w ciemno.
Nie musisz nikomu ufać — poniżej jest wszystko, co trzeba, żeby sprawdzić
samemu. Mod ma **623 linie Javy** w 7 plikach. To godzina czytania, nie tydzień.

## Czego ten mod NIE robi

Każde z poniższych da się sprawdzić w źródłach jednym `grep`:

| Nie robi | Jak sprawdzić |
|---|---|
| nie łączy się z siecią | `grep -rn "URL\|Socket\|InetAddress\|http" src/main/java/` → pusto |
| nie uruchamia procesów | `grep -rn "Runtime\|ProcessBuilder\|exec(" src/main/java/` → pusto |
| nie czyta Twoich plików | jedyna ścieżka w kodzie to `config/kowalskitablet.json` |
| nie zbiera danych | nie ma czym ich wysłać — patrz pierwszy wiersz |
| nie ma klucza do żadnego API | klucz żyje po stronie serwera, mod o nim nie wie |

## Co robi

Trzy rzeczy, wszystkie widoczne w kodzie:

1. **Czyta i zapisuje jeden plik** — `config/kowalskitablet.json`, czyli Twoje
   własne ikony. `Konfiguracja.java:52` wskazuje ścieżkę, 63-75 to całe IO.
2. **Rysuje ekran** — `TabletScreen.java`, zwykłe Forge GUI.
3. **Wysyła komendy czatu** — dwa miejsca w całym kodzie:
   `TabletScreen.java:225` i `TabletAskScreen.java:47`, oba przez
   `player.connection.sendCommand(...)`. To ta sama droga, co wpisanie komendy
   z klawiatury. Mod nie może zrobić nic, czego nie możesz zrobić sam.

Komendy bierze z Twojej konfiguracji, nie z kodu — jeśli wpiszesz `/help`,
wyśle `/help`.

## Zbuduj sam zamiast brać gotowca

Najpewniejsza droga: nie używaj przysłanego jara.

    git clone <adres repo>
    cd kowalski-tablet
    ./gradlew build

Jar ląduje w `build/libs/`. Potrzebny JDK 17.

## Co jest w jarze

Otwórz 7-zipem. Zobaczysz skompilowane klasy z `pl/kowalski/tablet/`,
31 ikon PNG 64x64, dwa pliki tłumaczeń i `mods.toml`. Nic więcej.

## Instalacja

Wrzuć jar do `mods/`. Działa po stronie klienta — serwer go nie potrzebuje.
Przedmiot nazywa się „Tablet Kowalskiego", jest w zakładce narzędzi.
Prawy przycisk otwiera ekran, prawy na ikonie edytuje, przeciąganie przesuwa.

Komendy, które ikony wysyłają, muszą istnieć na serwerze — bez skryptu
Kowalskiego mod po prostu wyśle komendę, której serwer nie zna.

## Licencja

MIT — rób z tym co chcesz.
