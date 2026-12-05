# Co ustawic na GitHubie

Nie moge zalozyc repo z tej sesji - mam dostep tylko do repozytoriow juz
podpietych. Zaloz dwa puste repo, reszta jest gotowa (jest juz pierwszy commit
i galaz `main`).

## Repo 1: kowalski

- **Name:** `kowalski`
- **Visibility:** Public
- **Description:**
  `Server-side Minecraft assistant for a GregTech/AE2 skyblock. KubeJS script, factory exporter, optional Claude bridge (off by default).`
- **Topics:** `minecraft` `kubejs` `forge` `gregtech` `ae2` `minecraft-server` `claude`
- **Initialize with:** nic. Bez README, bez .gitignore, bez licencji -
  wszystko juz jest w paczce.
- **Features:** Issues on, Wiki off, Projects off, Discussions off
- **License** pokaze sie sama jako MIT, bo plik LICENSE jest w repo.

Po zalozeniu, w rozpakowanym katalogu `repo-kowalski`:

    git remote add origin https://github.com/Mathet1997/kowalski.git
    git push -u origin main

## Repo 2: kowalski-tablet

- **Name:** `kowalski-tablet`
- **Visibility:** Public
- **Description:**
  `Client-side Forge 1.20.1 mod: an icon desktop that fires Kowalski's chat commands. No network, no data collection, 623 lines.`
- **Topics:** `minecraft` `forge` `minecraft-mod` `forge-mod` `minecraft-1-20-1`
- **Initialize with:** nic
- **Features:** Issues on, Wiki off, Projects off, Discussions off

W katalogu `kowalski-tablet`:

    git remote add origin https://github.com/Mathet1997/kowalski-tablet.git
    git push -u origin main

## Ustawienia, ktore warto wlaczyc w obu

- Settings -> General -> **Require contributors to sign off** : nie trzeba
- Settings -> Branches -> chron `main`, jesli dopuszczasz kogos jeszcze
- Settings -> Security -> **Private vulnerability reporting**: on
  (darmowe, a przy publicznym repo wyglada powaznie)
- Settings -> Actions -> jesli nie masz workflowow, ustaw
  **Disable Actions** - mniej powierzchni

## Czego NIE wrzucac

W `.gitignore` sa juz wykluczone: `rozmowy/`, `archiwum/`, `*.log`,
`.ostatnie*`, `build/`.

Sprawdz przed pushem, czy nie wjechalo nic z tych rzeczy:

    git ls-files | grep -iE "token|key|secret|rcon|\.env|stan\.json"

Powinno byc pusto. `stan.json` to zrzut waszej bazy - trzyma sie w prywatnym
`Star_Tech_Flush`, nie tutaj.

## Co wyslac graczom

Jeden link na kazde repo i jedno zdanie:

> Kod jest otwarty, mozecie przeczytac albo zbudowac sami.
> Most do Claude jest domyslnie wylaczony i mowie za kazdym razem, gdy go wlaczam.
