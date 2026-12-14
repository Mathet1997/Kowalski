// Kowalski - stroz zlecen AE2.  Wersja 2: ma puls.
//
// Czyta i mowi. Zadnej metody zmieniajacej stan (cancel, setJobSuspended,
// submitJob) tu nie ma i nie bedzie bez osobnej decyzji.
//
// API potwierdzone sonda 22.11, nie zgadywane:
//   grid.getCraftingService()         -> appeng.me.service.CraftingService
//   svc.getCpus()                     -> klastry
//   cpu.craftingLogic                 -> appeng.crafting.execution.CraftingCpuLogic
//   logic.getAllItems(KeyCounter)     -> pozycje zlecenia
//   logic.getStored / getWaitingFor / getPendingOutputs(key)
//        -> kolumny Available / Scheduled / Crafting z ekranu AE2
//   logic.getLastModifiedOnTick()     -> w ZEGARZE AE2, nie czasu swiata
//   logic.isJobSuspended(), logic.isCantStoreItems()
//
// Pulapki wdeptane po drodze, zeby nie wdeptac drugi raz:
//   - level.getGameTime() NIE istnieje na opakowaniu KubeJS
//   - getLastModifiedOnTick liczy w liczniku AE2 (zero przy starcie serwera).
//     Porownanie go z czasem swiata dalo "bez ruchu od 221 dni".
//   - getProviders trzeba wolac refleksja: Rhino szuka po klasie konkretnej
//     i nie dopasowuje AEItemKey do parametru AEKey
//   - getJobStatus().totalItems() to zaslepka (Integer.MAX_VALUE nawet przy
//     swiezym zleceniu na dwie pozycje). Postepu z tego NIE liczymy.
//
// Komendy:
//   /kowalski              przeglad zlecen
//   /kowalski <nr>         rozpiska pozycji dla CPU
//   /kowalski spij [min]   cisza; bez argumentu az do odwolania
//   /kowalski wstawaj      budzi i mowi, co przegapil

var KW_KOTWICA = [18, 66, -61]   // kabel pod terminalem craftingu, siec glowna
var KW_PROG_TYKI = 6000          // 5 min bez ruchu zanim uznam zlecenie za stojace.
                                 // 30 s bylo za ostro: przy dlugich cyklach (Assembly
                                 // Line, chemia po 200 tyknac) przerwa tej dlugosci
                                 // jest normalna i Kowalski oglaszalby zgon zywego
                                 // zlecenia. Martwe stoi godzinami, wiec pieciu minut
                                 // cierpliwosci nic nie kosztuje.
var KW_CO_ILE = 200              // puls co 200 tyknac = 10 s
var KW_TYLKO_OPOM = true         // false = mowi do wszystkich na serwerze
var KW_TYLKO_GRACZA = true       // wartosc POCZATKOWA; przestawia sie w grze
                                 // komenda /kowalski automat. Puls pilnuje tylko
                                 // zlecen zlozonych recznie.
                                 // Automatyka miele w tle bez przerwy i nikt jej
                                 // nie wyglada; czekasz na to, co sam zamowiles.
                                 // Przeglad /kowalski pokazuje WSZYSTKO niezaleznie.

// stan miedzy tyknieciami; ginie przy restarcie i tak ma byc,
// bo po restarcie "stoi od zawsze" znaczy co innego
var KW = {
    licznik: 0,
    znane: {},        // nr CPU -> ostatni werdykt
    spiDo: -1,        // tyk AE2, do ktorego milczy; 0 = spi bez konca; -1 = czuwa
    przegapione: [],
    startTyk: -1,
    tylkoGracza: KW_TYLKO_GRACZA,
    poz: null,          // gdzie stoi wedlug nas - pozycje prowadzimy sami,
                        // bo odczytanie jej komenda jest drozsze niz warte
    posterunek: null,   // dokad wraca
    trasa: null,        // {faza, cel, pulap}
    problem: null       // ostatnia znana pozycja blokady
}

// ---------------------------------------------------------------- narzedzia

function kwPisz(buf, linia) {
    buf.push(linia)
    console.info('KOWALSKI | ' + linia)
}

// Prefiks "t-" zeby czasu nie dalo sie pomylic z iloscia. Ilosci pisza
// sie ze sztukami albo mB, czasy zawsze z t-.
function kwCzas(tyki) {
    if (tyki < 0) return '?'
    var s = Math.floor(tyki / 20)
    if (s < 60) return 't-' + s + 's'
    var m = Math.floor(s / 60)
    if (m < 60) return 't-' + m + 'm'
    var h = Math.floor(m / 60)
    if (h < 48) {
        // Blisko pelnej godziny minuty tylko zasmiecaja - przyciagam do niej.
        var rm = m % 60
        if (rm <= 10) return 't-' + h + 'h'
        if (rm >= 50) return 't-' + (h + 1) + 'h'
        return 't-' + h + 'h' + rm + 'm'
    }
    // Powyzej dwoch dni godziny nie wnosza nic - zaokraglam do pelnego dnia.
    return 't-' + Math.round(h / 24) + 'd'
}

// Licznik AE2. NIE czas swiata - to dwa rozne zegary.
function kwTeraz() {
    try { return Java.loadClass('appeng.hooks.ticking.TickHandler').instance().getCurrentTick() } catch (e) { }
    return -1
}

function kwPos(x, y, z) {
    var BP = Java.loadClass('net.minecraft.core.BlockPos')
    return new BP(parseInt(x, 10), parseInt(y, 10), parseInt(z, 10))
}

function kwSiec(level, pos) {
    var be = level.getBlockEntity(pos)
    if (be === null) return null
    var grid = null
    try { grid = be.getMainNode().getGrid() } catch (e) { }
    if (grid === null) { try { var n = be.getGridNode(null); if (n !== null) grid = n.getGrid() } catch (e) { } }
    if (grid === null) {
        try {
            var ds = Java.loadClass('net.minecraft.core.Direction').values()
            for (var i = 0; i < ds.length && grid === null; i++) {
                var nn = be.getGridNode(ds[i])
                if (nn !== null) grid = nn.getGrid()
            }
        } catch (e) { }
    }
    return grid
}

var KW_M_PROVIDERS = null
var KW_BLAD_PROVIDEROW = ''

// Method.invoke ma varargs. Rhino raz rozwija je sam, raz nie - zaleznie od
// tego, jak opakuje argument. Dlatego najpierw prosto, a jak padnie, to
// jawna tablica Object[], ktorej zadne rozwijanie juz nie dotyczy.
// ICraftingService NIE MA metody getProviders - sprawdzone javapem na
// appliedenergistics2-forge-15.5.4. Dlatego refleksja nie miala czego znalezc,
// a KubeJS i tak blokuje java.lang.reflect.Array filtrem klas.
// Publiczne API oddaje to wprost:
//   getCraftingFor(AEKey) -> Collection<IPatternDetails>   (ile patternow)
//   isCraftable(AEKey)    -> boolean                       (czy w ogole da sie zrobic)
// Zadnej refleksji, zadnego dopasowywania typow po klasie konkretnej.
function kwPatterny(svc, klucz) {
    try {
        var kol = svc.getCraftingFor(klucz)
        if (kol !== null) return { ile: kol.size(), skad: 'patterny' }
    } catch (e1) { }
    try {
        return { ile: svc.isCraftable(klucz) ? -1 : 0, skad: 'craftable' }
    } catch (e2) {
        return { ile: -2, skad: '' + e2 }
    }
}


function kwOpiszProvidera(p) {
    try {
        var be = null
        try { be = p.getBlockEntity() } catch (e) { }
        if (be === null) { try { be = p.getHost().getBlockEntity() } catch (e) { } }
        if (be !== null) {
            var bp = be.getBlockPos()
            return 'x' + bp.getX() + ' / z' + bp.getZ() + ' y' + bp.getY()
        }
    } catch (e) { }
    try { return p.getClass().getSimpleName() } catch (e) { return '?' }
}

function kwPozycje(logic) {
    var KC = Java.loadClass('appeng.api.stacks.KeyCounter')
    var kc = new KC()
    logic.getAllItems(kc)
    var lista = []
    var it = kc.iterator()
    while (it.hasNext()) {
        var e = it.next()
        var k = e.getKey()
        var w = { klucz: k, nazwa: '' + k, jest: 0, czeka: 0, wtoku: 0, plyn: false }
        try { w.plyn = ('' + k.getClass().getSimpleName()).indexOf('Fluid') >= 0 } catch (ex) { }
        try { w.jest = logic.getStored(k) } catch (ex) { }
        try { w.czeka = logic.getWaitingFor(k) } catch (ex) { }
        try { w.wtoku = logic.getPendingOutputs(k) } catch (ex) { }
        lista.push(w)
    }
    return lista
}

// --- wiedza: wspolny plik JSON ------------------------------------------
//
// JsonIO sprawdzone sonda 02.12: klasa jest, zapis i odczyt dzialaja,
// sciezka wzgledem katalogu kubejs. Plik edytujesz w notatniku ALBO
// komenda /kowalski zapamietaj - obie strony pisza do tego samego miejsca.
// Odczyt przy kazdym uzyciu, wiec zadnego /reload po zmianie notatek.
var KW_PLIK_WIEDZY = 'config/kowalski-wiedza.json'

// Nie wiadomo, od czego JsonIO liczy sciezke: od kubejs/ czy od katalogu
// instancji. Probujemy po kolei i zapamietujemy ta, ktora zadziala -
// zapis pojdzie dokladnie tam, skad udalo sie odczytac.
var KW_SCIEZKI_WIEDZY = [
    'config/kowalski-wiedza.json',
    'kubejs/config/kowalski-wiedza.json',
    'kowalski-wiedza.json',
    './config/kowalski-wiedza.json'
]
var KW_BLAD_WIEDZY = null

function kwWczytaj() {
    var powody = []
    for (var i = 0; i < KW_SCIEZKI_WIEDZY.length; i++) {
        var sc = KW_SCIEZKI_WIEDZY[i]
        try {
            var w = JsonIO.read(sc)
            if (w !== null && w !== undefined) {
                KW_PLIK_WIEDZY = sc          // od teraz czytamy i piszemy tutaj
                KW_BLAD_WIEDZY = null
                return w
            }
            powody.push(sc + ': pusto')
        } catch (e) {
            powody.push(sc + ': ' + e)
        }
    }
    KW_BLAD_WIEDZY = powody.join(' | ')
    console.info('KOWALSKI | plik wiedzy nieczytelny -> ' + KW_BLAD_WIEDZY)
    return null
}

// JsonIO oddaje strukture mapopodobna. Zamiast zgadywac jej typ, sieham
// przez pomocnik, ktory probuje obu sposobow dostepu.
function kwPole(ob, klucz) {
    if (ob === null || ob === undefined) return null
    try { var v = ob[klucz]; if (v !== undefined && v !== null) return v } catch (e) { }
    try { var g = ob.get(klucz); if (g !== undefined && g !== null) return g } catch (e) { }
    return null
}

function kwOpisMiejsca(bp) {
    var m = kwPole(kwPole(kwWczytaj(), 'miejsca'), bp.getX() + '/' + bp.getZ() + '/' + bp.getY())
    var o = kwPole(m, 'opis')
    return o ? '  — ' + o : ''
}

function kwProg(nazwa, domyslny) {
    var v = kwPole(kwPole(kwWczytaj(), 'progi'), nazwa)
    return (v === null) ? domyslny : v
}

// Klucz miejsca to x/z/y - budujemy go z pozycji, bo Brigadier nie
// przepuszcza ukosnikow w zwyklym argumencie tekstowym.
function kwKluczMiejsca(bp) {
    return bp.getX() + '/' + bp.getZ() + '/' + bp.getY()
}

function kwZapamietaj(source, bp, opis) {
    var out = []
    var klucz = kwKluczMiejsca(bp)
    var w = kwWczytaj()
    if (w === null) { kwPisz(out, 'Nie moge odczytac ' + KW_PLIK_WIEDZY); kwKoniec(source, out); return 1 }
    var m = kwPole(w, 'miejsca')
    if (m === null) { kwPisz(out, kwT('Brak sekcji miejsca w pliku.')); kwKoniec(source, out); return 1 }
    // Komendy Minecrafta ida x y z, nasze klucze x/z/y. Mowimy wprost,
    // co zrozumielismy, zeby zamiana nie przeszla niezauwazona.
    if (bp.getY() < -64 || bp.getY() > 320) {
        kwPisz(out, 'y=' + bp.getY() + ' jest poza swiatem. Komenda idzie x y z,')
        kwPisz(out, kwT('klucz w pliku x/z/y. Nie zapisuje - sprawdz kolejnosc.'))
        kwKoniec(source, out); return 1
    }
    try {
        m[klucz] = { opis: opis, zrodlo: 'kowalski' }
        JsonIO.write(KW_PLIK_WIEDZY, w)
        kwPisz(out, 'Zapamietane: x' + bp.getX() + ' z' + bp.getZ() + ' y' + bp.getY()
                  + '  [' + klucz + ']')
        kwPisz(out, opis)
    } catch (e) { kwPisz(out, 'Zapis nie przeszedl: ' + e) }
    kwKoniec(source, out)
    return 1
}

function kwZapomnij(source, bp) {
    var out = []
    var klucz = kwKluczMiejsca(bp)
    var w = kwWczytaj()
    var m = kwPole(w, 'miejsca')
    if (m === null) { kwPisz(out, kwT('Brak sekcji miejsca.')); kwKoniec(source, out); return 1 }
    try {
        delete m[klucz]
        JsonIO.write(KW_PLIK_WIEDZY, w)
        kwPisz(out, 'Zapomniane: ' + klucz)
    } catch (e) { kwPisz(out, 'Nie udalo sie: ' + e) }
    kwKoniec(source, out)
    return 1
}

function kwCoWiesz(source) {
    var out = []
    var m = kwPole(kwWczytaj(), 'miejsca')
    if (m === null) { kwPisz(out, kwT('Nic nie wiem - brak pliku albo sekcji miejsca.')); kwKoniec(source, out); return 1 }
    var n = 0
    for (var k in m) {
        var o = kwPole(m[k], 'opis'), z = kwPole(m[k], 'zrodlo')
        kwPisz(out, '  ' + k + '  ' + (o || '') + (z ? '  [' + z + ']' : ''))
        n++
        if (n >= 20) { kwPisz(out, kwT('  ... i wiecej, zajrzyj do pliku')); break }
    }
    if (n === 0) kwPisz(out, kwT('Plik jest pusty.'))
    kwKoniec(source, out)
    return 1
}

// --- wskazywanie providera blokujacej pozycji ---------------------------
//
// CraftingService.getProviders(IPatternDetails) istnieje, ale siedzi na klasie
// konkretnej, nie w interfejsie ICraftingService - a Rhino dopasowuje metody po
// typie, ktory widzi. Dlatego ide dluzsza, ale pewna droga: biore pattern przez
// getCraftingFor(klucz), potem przechodze wezly sieci i pytam kazdy, czy
// wystawia ICraftingProvider z tym patternem na liscie.
var KW_WSKAZ_TAG = 'kowalski_wskaz'
var KW_WSKAZ_TYKI = 600          // domyslne; nadpisuje je kowalski-wiedza.js
var KW_WSKAZ_DO = 0
var KW_WSKAZ_CPU = -1            // ktory procesor pokazywalem ostatnio
var KW_WSKAZ_I = -1              // ktora pozycja z jego kolejki

function kwPozWezla(node) {
    var o = null
    try { o = node.getOwner() } catch (e) { }
    if (o === null) return null
    try { var bp = o.getBlockPos(); if (bp !== null) return bp } catch (e) { }
    try { return o.getBlockEntity().getBlockPos() } catch (e) { }
    return null
}

function kwProviderKlucza(grid, svc, klucz) {
    var pat = null
    try {
        var kol = svc.getCraftingFor(klucz)
        if (kol === null) return null
        var pit = kol.iterator()
        if (pit.hasNext()) pat = pit.next()
    } catch (e) { return null }
    if (pat === null) return null

    var ICP = Java.loadClass('appeng.api.networking.crafting.ICraftingProvider')
    var it = grid.getNodes().iterator()
    while (it.hasNext()) {
        var node = it.next()
        var cp = null
        try { cp = node.getService(ICP) } catch (e) { continue }
        if (cp === null) continue
        var lista = null
        try { lista = cp.getAvailablePatterns() } catch (e) { continue }
        if (lista === null) continue
        for (var i = 0; i < lista.size(); i++) {
            var ok = false
            try { ok = lista.get(i).equals(pat) } catch (e) { }
            if (!ok) continue
            return { pos: kwPozWezla(node), ile: lista.size(),
                     blokuje: (function () { try { return cp.isBlocking() } catch (e) { return null } })() }
        }
    }
    return null
}

// Znacznik swieci PRZEZ SCIANY, bo zwykle czasteczki zza bloku sa niewidoczne,
// a provider potrafi siedziec pod podloga po drugiej stronie bazy.
function kwZnacznik(server, bp, opis) {
    kwKomenda(server, 'kill @e[tag=' + KW_WSKAZ_TAG + ']')
    var x = bp.getX() + 0.5, y = bp.getY(), z = bp.getZ() + 0.5
    kwKomenda(server, 'summon minecraft:armor_stand ' + x + ' ' + y + ' ' + z +
        ' {Marker:1b,Invisible:1b,Glowing:1b,NoGravity:1b,Invulnerable:1b,' +
        'Tags:["' + KW_WSKAZ_TAG + '"],CustomNameVisible:1b,' +
        'CustomName:\'{"text":"' + opis + '","color":"gold"}\'}')
    KW_WSKAZ_DO = kwTeraz() + kwProg('znacznikTyki', KW_WSKAZ_TYKI)
}

function kwPokaz(source, nr, dalej) {
    var out = []
    var server = source.server
    var siec = kwSiec(server.overworld(), kwPos(KW_KOTWICA[0], KW_KOTWICA[1], KW_KOTWICA[2]))
    if (siec === null) { kwPisz(out, kwT('Nie widze sieci spod kotwicy.')); kwKoniec(source, out); return 1 }
    var svc = siec.getCraftingService()
    var cpus = kwCpus(svc)
    nr = nr - 1
    if (nr < 0 || nr >= cpus.length) { kwPisz(out, 'Nie ma CPU o numerze ' + (nr + 1)); kwKoniec(source, out); return 1 }

    var logic = null
    try { logic = cpus[nr].craftingLogic } catch (e) { }
    if (logic === null) { kwPisz(out, 'Nie czytam logiki CPU[' + (nr + 1) + '].'); kwKoniec(source, out); return 1 }

    // Blokujaca pozycja to ta, ktora czeka, a nie jest w zadnej maszynie.
    var poz = kwPozycje(logic)
    var kand = []
    for (var i = 0; i < poz.length; i++) {
        if (poz[i].czeka > 0 && poz[i].wtoku === 0) kand.push(poz[i])
    }
    if (kand.length === 0) { kwPisz(out, kwT('Nic nie czeka na tym CPU.')); kwKoniec(source, out); return 1 }
    kand.sort(function (a, b) { return b.czeka - a.czeka })

    // Powtorzone wywolanie dla tego samego CPU przesuwa sie na kolejna
    // pozycje i zawija. Dzieki temu obchodzisz wszystkie blokady jedna
    // komenda, zamiast szukac ich po kolei w rozpisce.
    if (dalej && nr === KW_WSKAZ_CPU) KW_WSKAZ_I = (KW_WSKAZ_I + 1) % kand.length
    else { KW_WSKAZ_CPU = nr; KW_WSKAZ_I = 0 }

    var w = kand[KW_WSKAZ_I]
    var zn = kwProviderKlucza(siec, svc, w.klucz)
    if (zn === null || zn.pos === null) {
        kwPisz(out, 'stoi ' + kand.length + ', ten jest ' + (KW_WSKAZ_I + 1) + ': ' +
            kwKrotko(w.nazwa) + ' - nie znalazlem providera z tym patternem.')
        kwKoniec(source, out); return 1
    }
    var p = zn.pos
    kwPisz(out, 'stoi ' + kand.length + ', ten jest ' + (KW_WSKAZ_I + 1) + ': ' +
        kwKrotko(w.nazwa) + ', brakuje ' + w.czeka + (w.plyn ? ' mB' : ' szt'))
    kwPisz(out, 'provider: ' + p.getX() + ' / ' + p.getZ() + ' y' + p.getY() + kwOpisMiejsca(p) +
        '  (' + zn.ile + ' patternow' + (zn.blokuje === null ? '' : ', blokowanie ' + (zn.blokuje ? 'wl' : 'wyl')) + ')')
    kwZnacznik(server, p, kwKrotko(w.nazwa))
    kwPisz(out, 'Swieci ' + Math.round(KW_WSKAZ_TYKI / 20) + ' s.' +
        (kand.length > 1 ? '  Nastepna: /kowalski dalej' : ''))
    kwKoniec(source, out)
    return 1
}

// Jeden werdykt dla jednego CPU. Tu siedzi cala regula.
function kwOcen(cpu, teraz) {
    var logic = null
    try { logic = cpu.craftingLogic } catch (e) { }
    if (logic === null) return null

    var o = { cel: '?', odkad: -1, poz: [], wtoku: 0, czeka: 0, werdykt: '', stoi: false,
              kto: '?', surowo: '', logic: logic }
    o.kto = kwKtoZlecil(logic, cpu)
    try { o.cel = '' + logic.getFinalJobOutput() } catch (e) { }
    if (teraz >= 0) { try { o.odkad = teraz - logic.getLastModifiedOnTick() } catch (e) { } }
    o.poz = kwPozycje(logic)
    for (var j = 0; j < o.poz.length; j++) { o.wtoku += o.poz[j].wtoku; o.czeka += o.poz[j].czeka }

    var zawieszone = false, niemaGdzie = false
    try { zawieszone = logic.isJobSuspended() } catch (e) { }
    try { niemaGdzie = logic.isCantStoreItems() } catch (e) { }

    // Po restarcie serwera licznik AE2 rusza od zera, wiec "bez ruchu od"
    // jest wtedy nieodrozmialne od "stoi od zawsze". Osobna kategoria.
    var poRestarcie = (KW.startTyk >= 0 && teraz >= 0 && (teraz - KW.startTyk) < o.odkad)

    if (zawieszone) { o.werdykt = 'ZAWIESZONE RECZNIE' }
    else if (niemaGdzie) { o.werdykt = 'NIE MA GDZIE ODLOZYC WYJSCIA'; o.stoi = true }
    else if (o.wtoku === 0 && poRestarcie) { o.werdykt = 'ZAMROZONE OD RESTARTU'; o.stoi = true }
    else if (o.wtoku === 0 && o.odkad > KW_PROG_TYKI) { o.werdykt = 'STOI'; o.stoi = true }
    else if (o.wtoku === 0) { o.werdykt = 'czeka na start' }
    else { o.werdykt = 'pracuje, w maszynach: ' + o.wtoku }
    return o
}

// Gdzie fizycznie siedzi blokada: provider najwiekszej czekajacej pozycji.
// Ta sama droga, ktora wypisuje kwBlokery, tylko zwrocona jako wspolrzedne,
// zeby cialo mialo dokad poleciec.
function kwGdzieBlokada(poz, svc) {
    var kand = []
    for (var i = 0; i < poz.length; i++) {
        if (poz[i].czeka > 0 && poz[i].wtoku === 0) kand.push(poz[i])
    }
    if (kand.length === 0) return null
    kand.sort(function (a, b) { return b.czeka - a.czeka })
    try {
        var ps = kwProviderzy(svc, kand[0].klucz)
        var it = ps.iterator()
        while (it.hasNext()) {
            var pr = it.next()
            var be = null
            try { be = pr.getBlockEntity() } catch (e) { }
            if (be === null) { try { be = pr.getHost().getBlockEntity() } catch (e) { } }
            if (be !== null) {
                var bp = be.getBlockPos()
                return { x: bp.getX(), y: bp.getY(), z: bp.getZ() }
            }
        }
    } catch (e) { }
    return null
}

// Raport ma sie dac przeczytac na czacie, a nie w logu. Przedrostek
// przestrzeni nazw (gtceu:, ae2:) zjada pol linii i nic nie wnosi, dopoki
// nazwa jest jednoznaczna - pelna wersje pokazuje /kowalski <nr>.
function kwKrotko(nazwa) {
    var i = ('' + nazwa).indexOf(':')
    return i < 0 ? '' + nazwa : ('' + nazwa).substring(i + 1)
}

function kwBlokery(out, poz, svc, limit) {
    var kand = []
    for (var i = 0; i < poz.length; i++) {
        if (poz[i].czeka > 0 && poz[i].wtoku === 0) kand.push(poz[i])
    }
    if (kand.length === 0) { kwPisz(out, kwT('     (nic nie czeka)')); return }
    kand.sort(function (a, b) { return b.czeka - a.czeka })

    // Brak patternu to jedyna rzecz, ktora trzeba zobaczyc od razu - reszta
    // to szczegoly dla /kowalski <nr>. Dlatego osobno i przed lista.
    var bezwzoru = []
    for (var j = 0; j < kand.length; j++) {
        var pat = kwPatterny(svc, kand[j].klucz)
        if (pat.ile === -2) { if (KW_BLAD_PROVIDEROW === '') KW_BLAD_PROVIDEROW = pat.skad }
        else if (pat.ile === 0) bezwzoru.push(kwKrotko(kand[j].nazwa))
    }

    var opis = []
    for (var k = 0; k < kand.length && k < limit; k++) {
        opis.push(kwKrotko(kand[k].nazwa) + ' ' + kand[k].czeka)
    }
    if (kand.length > limit) opis.push('+' + (kand.length - limit))
    kwPisz(out, '     czeka: ' + opis.join(', '))

    if (bezwzoru.length > 0) kwPisz(out, '     BRAK PATTERNU: ' + bezwzoru.join(', '))
    if (KW_BLAD_PROVIDEROW !== '') {
        kwPisz(out, '     (patterny: ' + KW_BLAD_PROVIDEROW + ')')
        KW_BLAD_PROVIDEROW = ''
    }
}

// --------------------------------------------------------------- mowienie

// null = jak dotad (OP-owie albo wszyscy). Nazwa gracza = tylko do niego.
var KW_SZEPT = null

function kwMow(server, linie) {
    var txt = []
    for (var i = 0; i < linie.length; i++) txt.push('[Kowalski] ' + linie[i])
    try {
        var gracze = server.getPlayerList().getPlayers()
        for (var g = 0; g < gracze.size(); g++) {
            var p = gracze.get(g)
            if (KW_SZEPT !== null) {
                var kto = ''
                try { kto = '' + p.getName().getString() } catch (e) { }
                if (kto !== KW_SZEPT) continue
            }
            else if (KW_TYLKO_OPOM) { try { if (!p.hasPermissions(2)) continue } catch (e) { } }
            for (var t = 0; t < txt.length; t++) p.sendSystemMessage(Text.of(txt[t]))
        }
    } catch (e) {
        if (KW_SZEPT === null) {
            for (var t2 = 0; t2 < txt.length; t2++) { try { server.tell(Text.of(txt[t2])) } catch (e2) { } }
        }
    }
    for (var c = 0; c < linie.length; c++) console.info('KOWALSKI | ' + linie[c])
}

// ----------------------------------------------------------------- puls

ServerEvents.loaded(event => {
    KW.startTyk = kwTeraz()
    KW.znane = {}
    KW.przegapione = []
    console.info('KOWALSKI | start, tyk AE2 = ' + KW.startTyk)
})

ServerEvents.tick(event => {
    KW.licznik++
    if (KW.licznik < KW_CO_ILE) return
    KW.licznik = 0
    try { kwPuls(event.server) } catch (e) { console.info('KOWALSKI | puls padl: ' + e) }
})

function kwPuls(server) {
    // Znacznik gasnie sam - inaczej zostalby na stale i mylil przy nastepnym razem.
    if (KW_WSKAZ_DO > 0 && kwTeraz() > KW_WSKAZ_DO) {
        kwKomenda(server, 'kill @e[tag=' + KW_WSKAZ_TAG + ']')
        KW_WSKAZ_DO = 0
    }
    var level = server.overworld()
    var grid = kwSiec(level, kwPos(KW_KOTWICA[0], KW_KOTWICA[1], KW_KOTWICA[2]))
    if (grid === null) return
    var svc = grid.getCraftingService()
    if (svc === null) return
    var teraz = kwTeraz()
    if (KW.startTyk < 0) KW.startTyk = teraz

    var cpus = kwCpus(svc)
    var nowe = {}
    var zdarzenia = []
    var ile = 0, stoi = 0

    for (var i = 0; i < cpus.length; i++) {
        if (!cpus[i].isBusy()) continue
        var o = kwOcen(cpus[i], teraz)
        if (o === null) continue
        var kl = kwKlucz(cpus[i]) || ('nr' + i)
        nowe[kl] = o.werdykt

        // Nieznanego zleceniodawcy traktuje jak swojego. Gdyby rozpoznawanie
        // przestalo dzialac, Kowalski bedzie gadal za duzo - a to jest usterka,
        // ktora widac. Filtr odwrotny zamknalby mu usta po cichu.
        var pilnuje = (!KW.tylkoGracza) || o.kto === 'gracz' || o.kto === '?'
        if (pilnuje) { ile++; if (o.stoi) stoi++ }

        var bylo = KW.znane[kl]
        if (!pilnuje) continue
        if (bylo === undefined) continue          // nowe zlecenie - nie krzycz
        if (bylo === o.werdykt) continue          // nic sie nie zmienilo
        if (o.stoi) {
            var gdzie = kwGdzieBlokada(o.poz, svc)
            if (gdzie !== null) KW.problem = gdzie
            zdarzenia.push({ tekst: 'CPU[' + i + '] [' + o.kto + '] ' + o.werdykt + '. ' + o.cel +
                (gdzie !== null ? '  (x' + gdzie.x + ' / z' + gdzie.z + ' y' + gdzie.y + ')' : ''), dane: o })
        } else if (bylo === 'STOI' || bylo === 'ZAMROZONE OD RESTARTU' ||
                   bylo === 'NIE MA GDZIE ODLOZYC WYJSCIA') {
            zdarzenia.push({ tekst: 'CPU[' + i + '] ruszylo. ' + o.cel, dane: null })
        }
    }
    // O zakonczonych zleceniach CELOWO nie melduje. Stroz ma mowic, gdy cos
    // stoi, a nie gratulowac kazdego udanego craftu.
    KW.znane = nowe
    if (kwSpi(teraz)) kwTabliczka(server, 'Kowalski - spi', 'dark_gray')
    else if (stoi > 0) kwTabliczka(server, 'Kowalski - ' + stoi + ' stoi', 'red')
    else if (ile > 0) kwTabliczka(server, 'Kowalski - ' + ile + ' w toku', 'green')
    else kwTabliczka(server, 'Kowalski - cisza', 'gray')

    if (zdarzenia.length === 0) return

    if (kwSpi(teraz)) {
        for (var z = 0; z < zdarzenia.length; z++) KW.przegapione.push(zdarzenia[z].tekst)
        if (KW.przegapione.length > 40) KW.przegapione.splice(0, KW.przegapione.length - 40)
        return
    }
    var linie = []
    for (var z2 = 0; z2 < zdarzenia.length; z2++) {
        linie.push(zdarzenia[z2].tekst)
        if (zdarzenia[z2].dane !== null) {
            var buf = []
            kwBlokery(buf, zdarzenia[z2].dane.poz, svc, 2)
            for (var b = 0; b < buf.length; b++) linie.push(buf[b])
        }
    }
    kwMow(server, linie)
}

function kwSpi(teraz) {
    if (KW.spiDo === -1) return false
    if (KW.spiDo === 0) return true
    if (teraz < 0) return true
    if (teraz >= KW.spiDo) { KW.spiDo = -1; return false }
    return true
}

// Kto zlecil: gracz przez terminal czy automatyka.
//
// NIEPOTWIERDZONE - nazwy metod znam ze zrzutu sondy, ale nigdy ich nie
// wolalem. Dlatego kazda proba osobno, a przy niepowodzeniu oddaje '?'
// zamiast zgadywac. Tryb szczegolowy wypisuje surowe wartosci, zeby dalo
// sie sprawdzic, co naprawde zwracaja.
//
// ICraftingLink.isStandalone() == true  -> zlecenie bez zleceniodawcy,
//    czyli reka gracza z terminala. Z requesterem -> automatyka.
function kwKtoZlecil(logic, cpu) {
    try {
        var link = logic.getLastLink()
        if (link !== null) {
            try { if (link.isStandalone()) return 'gracz' } catch (e) { }
            try { if (link.getRequester() !== null) return 'automat' } catch (e) { }
        }
    } catch (e) { }
    // zapasowo: tryb samego procesora. Nie mowi, kto zlecil, tylko kogo
    // ten procesor w ogole obsluguje - wiec rozstrzyga jedynie jednoznacznie.
    try {
        var m = '' + cpu.getSelectionMode()
        if (m.toLowerCase().indexOf('machine') >= 0) return 'automat'
        if (m.toLowerCase().indexOf('player') >= 0) return 'gracz'
    } catch (e) { }
    return '?'
}

function kwSurowo(cpu, logic) {
    var cz = []
    try { cz.push('selectionMode=' + cpu.getSelectionMode()) } catch (e) { cz.push('selectionMode BLAD') }
    try {
        var l = logic.getLastLink()
        if (l === null) { cz.push('lastLink=NULL') }
        else {
            cz.push('lastLink=' + l.getClass().getSimpleName())
            try { cz.push('standalone=' + l.isStandalone()) } catch (e) { cz.push('standalone BLAD') }
            try { var r = l.getRequester(); cz.push('requester=' + (r === null ? 'NULL' : r.getClass().getSimpleName())) }
            catch (e) { cz.push('requester BLAD') }
        }
    } catch (e) { cz.push('lastLink BLAD ' + e) }
    return cz.join(', ')
}

// svc.getCpus() oddaje ZBIOR - kolejnosc toArray() nie jest stala, wiec numer
// indeksu co tyknac wskazuje inny procesor. Pierwsza wersja na tym polegla:
// zlecenia pozornie znikaly i wracaly, a Kowalski meldowal to bez konca.
// Tozsamoscia jest polozenie klastra, a liste sortuje, zeby numery z
// /kowalski <nr> znaczyly to samo miedzy wywolaniami.
function kwKlucz(cpu) {
    try { return '' + cpu.getBoundsMin() } catch (e) { return null }
}

// GUI AE2 numeruje procesory po swojemu, a ja po pozycji klastra - dwa
// niezalezne porzadki tego samego zbioru. Zeby nie trzeba bylo ich godzic,
// dopisuje to, co w GUI widac na kafelku: pamiec i liczbe koprocesorow.
// Po tej parze wiersz w grze rozpoznajesz bez zadnych numerow.
function kwWizytowka(cpu) {
    var opis = []
    try {
        var b = cpu.getAvailableStorage()
        opis.push(b >= 1024 ? (Math.round(b / 1024 * 100) / 100) + 'k' : '' + b)
    } catch (e) { }
    try {
        var ko = cpu.getCoProcessors()
        if (ko > 0) opis.push('x' + ko)
    } catch (e) { }
    try {
        var bp = cpu.getBoundsMin()
        opis.push(bp.getX() + '/' + bp.getZ() + ' y' + bp.getY())
    } catch (e) { }
    return opis.length > 0 ? ' (' + opis.join(', ') + ')' : ''
}

function kwCpus(svc) {
    // AE2 nadaje numery w GUI tak: nextCpuSerial startuje od 1 i rosnie przy
    // przechodzeniu po getCpus() (CraftingStatusMenu.getOrAssignCpuSerial).
    // Zbior jest ImmutableSet, wiec kolejnosc jest ta sama dla obu stron -
    // wystarczy jej NIE ruszac, a moje numery zgadzaja sie z tymi z gry.
    // Sortowanie po pozycji klastra, ktore tu bylo, wlasnie to psulo.
    // Tozsamosc do sledzenia zastoju idzie osobno, przez kwKlucz/boundsMin,
    // wiec numer moze sie przesunac bez gubienia licznika "bez ruchu od".
    var arr = svc.getCpus().toArray()
    var lista = []
    for (var i = 0; i < arr.length; i++) lista.push(arr[i])
    return lista
}


// ------------------------------------------------------------------ cialo
//
// Stojak ze zbroja z tagiem, zeby nie trzeba bylo pilnowac UUID - selektor
// @e[tag=...] dziala po restarcie serwera tak samo. Tabliczke nad glowa
// odswieza puls, wiec stojak pokazuje stan zamiast byc ozdoba.
//
// Glowy celowo NIE zakladam z poziomu skryptu: wybor skina nalezy do
// ciebie, a slot jest odblokowany, wiec zalozysz dowolna recznie.

var KW_TAG = 'kowalski'
var KW_PATRZY_CO = 10            // co ile tyknac obraca sie za graczem (10 = 0,5 s)
var KW_ZASIEG = 10               // blokow; dalej nie reaguje, zeby nie krecil mlynka
var KW_LOT_CO = 5                // co ile tyknac krok lotu (5 = 4 kroki na sekunde)
var KW_LOT_KROK = 1.8            // blokow na krok
var KW_LOT_PULAP = 6             // o ile nad wyzszym punktem leci, zeby nie przenikac przez baze
var KW_OSTATNIA_NAZWA = ''

// Tekstura glowy, base64 z bazy glow (dlugie "eyJ0ZXh0dXJlcyI6...").
// Czat w Minecrafcie tnie komendy na 256 znakach, wiec /give z taka tekstura
// nigdy nie przejdzie z reki. Komenda puszczona ze skryptu zadnemu limitowi
// nie podlega - stad ta stala.
//
// Wklej tu SAM ciag base64, bez cudzyslowow z komendy /give i bez reszty NBT.
// Puste = Kowalski chodzi bez glowy i mozesz mu ja zalozyc recznie.
var KW_GLOWA = 'eyJ0ZXh0dXJlcyI6eyJTS0lOIjp7InVybCI6Imh0dHA6Ly90ZXh0dXJlcy5taW5lY3JhZnQubmV0L3RleHR1cmUvODg5NGQyMGI0ZmRkNjYzNmJhYzhlZjBhZjhjMjYwOGI3ZTlmNDgyY2ZjOTYxZjJlZTg2ZTRhN2MzNDA5ZWRmOCJ9fX0='

// --- cialo: stojak czy prawdziwy NPC -------------------------------------
//
// 'taterzen' = NPC z Taterzensa: chodzi, ma skore gracza, zachowuje sie jak
//              postac, a nie jak manekin. Wymaga moda NA SERWERZE.
// 'stojak'   = stary armor stand, dziala bez zadnych modow.
//
// Taterzens jest server-side: podmienia typ encji na vanillowy w pakietach,
// wiec klient niczego nie potrzebuje.
var KW_CIALO = 'taterzen'

// Skora. Taterzens kopiuje ja z KONTA ISTNIEJACEGO GRACZA - sama tekstura
// base64 (KW_GLOWA) dziala tylko dla glowy na stojaku.
var KW_SKIN = 'Scientific_Pengu'

var KW_IMIE = 'Kowalski'
var KW_TYP_NPC = 'taterzens:npc'
var KW_NICK = ''          // czyj kontekst uzywamy do komend /npc edit

// @e z tagiem dziala tak samo dla stojaka i dla NPC, wiec reszta skryptu
// (lot, obrot, tabliczka) zostaje bez zmian.
function kwNick(gracz) {
    try { if (gracz.username) return gracz.username } catch (e) { }
    try { return gracz.getName().getString() } catch (e) { }
    return ''
}

function kwKomenda(server, cmd) {
    try { server.runCommandSilent(cmd); return true }
    catch (e) { console.info('KOWALSKI | komenda padla: ' + cmd + ' -> ' + e); return false }
}

// Tabliczka. Tylko ASCII - polskie znaki potrafia sie rozjechac
// przy przechodzeniu przez konsole i RCON.
function kwTabliczka(server, tekst, kolor) {
    if (tekst === KW_OSTATNIA_NAZWA) return      // nie zasmiecaj komendami co 10 s
    KW_OSTATNIA_NAZWA = tekst
    var json = '{"text":"' + tekst + '","color":"' + kolor + '"}'
    kwKomenda(server, 'data merge entity @e[tag=' + KW_TAG + ',limit=1] {CustomName:\'' + json + '\'}')
}

// Obrot za najblizszym graczem. Osobny, szybszy licznik niz puls - puls bije
// co 10 s, a to musi nadazac za chodzeniem. Gdy nikogo nie ma w poblizu,
// komenda nie jest nawet wysylana.
var KW_LICZNIK_OBROTU = 0

// ------------------------------------------------------------------- lot
//
// Stojak nie chodzi, wiec przenosi sie skokami. Przy NoGravity wychodzi z tego
// suniecie w powietrzu. Leci po luku: wznosi sie ponad baze, przelatuje,
// opada - inaczej przenikalby przez sciany, co wyglada fatalnie.
//
// Pozycje prowadzimy w skrypcie zamiast odczytywac ja z gry. Jesli ktos
// przestawi stojak recznie, rozjedzie sie do nastepnego /kowalski cialo.

function kwOdleglosc2D(a, b) {
    var dx = a.x - b.x, dz = a.z - b.z
    return Math.sqrt(dx * dx + dz * dz)
}

function kwFollow(server, typ) {
    if (KW_CIALO !== 'taterzen' || KW_NICK === '') return
    var ogon = (typ === 'UUID') ? ' UUID ' + KW_NICK : ' ' + typ
    kwKomenda(server, 'execute as ' + KW_NICK + ' at @s run npc edit movement follow' + ogon)
}

function kwLec(server, cel) {
    if (KW.poz === null) return false
    // W locie Taterzens nie moze probowac isc wlasnymi nogami - teleport
    // i pathfinding ciagnelyby go w dwie strony.
    kwFollow(server, 'NONE')
    if (KW_CIALO === 'taterzen') {
        kwKomenda(server, 'data merge entity @e[tag=' + KW_TAG + ',limit=1] {NoGravity:1b}')
    }
    var pulap = Math.max(KW.poz.y, cel.y) + KW_LOT_PULAP
    KW.trasa = { faza: 'wznos', cel: cel, pulap: pulap }
    return true
}

function kwKrokLotu(server) {
    if (KW.trasa === null || KW.poz === null) return
    var t = KW.trasa, p = KW.poz, c = t.cel

    if (t.faza === 'wznos') {
        p.y = Math.min(t.pulap, p.y + KW_LOT_KROK)
        if (p.y >= t.pulap - 0.1) t.faza = 'lot'
    } else if (t.faza === 'lot') {
        var d = kwOdleglosc2D(p, c)
        if (d <= KW_LOT_KROK) { p.x = c.x; p.z = c.z; t.faza = 'opad' }
        else { p.x += (c.x - p.x) / d * KW_LOT_KROK; p.z += (c.z - p.z) / d * KW_LOT_KROK }
    } else {
        p.y = Math.max(c.y, p.y - KW_LOT_KROK)
        if (p.y <= c.y + 0.1) {
            p.y = c.y
            KW.trasa = null
            if (KW_CIALO === 'taterzen') {
                kwKomenda(server, 'data merge entity @e[tag=' + KW_TAG + ',limit=1] {NoGravity:0b}')
            }
        }
    }
    kwKomenda(server, 'tp @e[tag=' + KW_TAG + ',limit=1] ' +
        (Math.round(p.x * 100) / 100) + ' ' + (Math.round(p.y * 100) / 100) + ' ' +
        (Math.round(p.z * 100) / 100))
}

function kwChodz(source) {
    var out = []
    var g = null
    try { g = source.player } catch (e) { }
    if (g === null) { kwPisz(out, kwT('Zawolac mnie mozesz tylko z gry.')); kwKoniec(source, out); return 1 }
    if (KW.poz === null) { kwPisz(out, kwT('Nie mam ciala. /kowalski cialo')); kwKoniec(source, out); return 1 }
    if (KW_CIALO === 'taterzen') {
        // Taterzens ma wlasny tryb podazania - chodzi na nogach, omija
        // przeszkody i wyglada lepiej niz skakanie teleportem.
        KW_NICK = kwNick(g)
        KW.trasa = null
        kwKomenda(source.server, 'data merge entity @e[tag=' + KW_TAG + ',limit=1] {NoGravity:0b}')
        kwFollow(source.server, 'UUID')
        kwPisz(out, kwT('Ide za toba. Zostawic: /kowalski wroc'))
        kwKoniec(source, out)
        return 1
    }
    kwLec(source.server, { x: Math.floor(g.x) + 0.5, y: Math.floor(g.y), z: Math.floor(g.z) + 0.5 })
    kwPisz(out, kwT('Juz lece.'))
    kwKoniec(source, out)
    return 1
}

function kwIdzDoProblemu(source) {
    var out = []
    if (KW.poz === null) { kwPisz(out, kwT('Nie mam ciala. /kowalski cialo')); kwKoniec(source, out); return 1 }
    if (KW.problem === null) {
        kwPisz(out, kwT('Nie wiem o zadnej blokadzie. Nic nie stoi albo nie znam jej miejsca.'))
        kwKoniec(source, out); return 1
    }
    kwLec(source.server, { x: KW.problem.x + 0.5, y: KW.problem.y, z: KW.problem.z + 0.5 })
    kwPisz(out, 'Lece pod x' + KW.problem.x + ' / z' + KW.problem.z + ' y' + KW.problem.y + '.')
    kwKoniec(source, out)
    return 1
}

function kwWroc(source) {
    var out = []
    if (KW.poz === null || KW.posterunek === null) {
        kwPisz(out, kwT('Nie mam dokad wracac.')); kwKoniec(source, out); return 1
    }
    kwLec(source.server, { x: KW.posterunek.x, y: KW.posterunek.y, z: KW.posterunek.z })
    kwPisz(out, kwT('Wracam na posterunek.'))
    kwKoniec(source, out)
    return 1
}

var KW_LICZNIK_LOTU = 0
var KW_LICZNIK_ODP = 0

ServerEvents.tick(event => {
    try { kwKolejkaMowy(event.server) } catch (e) { }
    KW_LICZNIK_ODP++
    if (KW_LICZNIK_ODP >= 20) {
        KW_LICZNIK_ODP = 0
        try { kwSprawdzOdpowiedz(event.server) } catch (e) { }
    }
    KW_LICZNIK_LOTU++
    if (KW_LICZNIK_LOTU >= KW_LOT_CO) {
        KW_LICZNIK_LOTU = 0
        try { kwKrokLotu(event.server) } catch (e) { }
    }
    KW_LICZNIK_OBROTU++
    if (KW_LICZNIK_OBROTU < KW_PATRZY_CO) return
    KW_LICZNIK_OBROTU = 0
    if (KW.trasa !== null) return          // w locie nie krec sie za graczem
    try {
        if (event.server.getPlayerList().getPlayers().size() === 0) return
        kwKomenda(event.server,
            'execute as @e[tag=' + KW_TAG + ',limit=1] at @s run ' +
            'tp @s ~ ~ ~ facing entity @p[distance=..' + KW_ZASIEG + ']')
    } catch (e) { }
})

function kwPostaw(source) {
    var out = []
    var gracz = null
    try { gracz = source.player } catch (e) { }
    if (gracz === null) {
        kwPisz(out, kwT('Ciało stawiam tylko z gry - musisz gdzies stac.'))
        kwKoniec(source, out); return 1
    }
    var server = source.server
    kwKomenda(server, 'kill @e[tag=' + KW_TAG + ']')
    var x = Math.floor(gracz.x), y = Math.floor(gracz.y), z = Math.floor(gracz.z)

    if (KW_CIALO === 'taterzen') {
        var nick = kwNick(gracz)
        if (nick === '') {
            kwPisz(out, kwT('Nie umiem odczytac twojego nicku - przestaw KW_CIALO na stojak.'))
            kwKoniec(source, out); return 1
        }
        // /npc create wymaga gracza jako zrodla (getPlayerOrException), a skrypt
        // jest konsola - stad execute as. Przy okazji NPC zostaje zaznaczony
        // do edycji dla tego gracza, wiec kolejne /npc edit ... trafiaja w niego.
        var zrob = kwKomenda(server, 'execute as ' + nick + ' at @s run npc create ' + KW_IMIE)
        if (!zrob) {
            kwPisz(out, kwT('npc create nie przeszlo - czy Taterzens jest na SERWERZE?'))
            kwKoniec(source, out); return 1
        }
        kwKomenda(server, 'tag @e[type=' + KW_TYP_NPC + ',sort=nearest,limit=1] add ' + KW_TAG)
        // NoGravity, zeby nie spadal miedzy skokami lotu; Silent, zeby nie
        // wydawal dzwiekow moba; Invulnerable, zeby creeper go nie skasowal.
        // NoGravity NIE na stale: latajacy mob nie chodzi po ziemi, a wtedy
        // 'follow' Taterzensa przestaje dzialac. Wlaczam je tylko na czas lotu.
        kwKomenda(server, 'data merge entity @e[tag=' + KW_TAG + ',limit=1] ' +
            '{Silent:1b,Invulnerable:1b}')
        KW_NICK = nick
        if (KW_SKIN !== '') {
            kwKomenda(server, 'execute as ' + nick + ' at @s run npc edit skin ' + KW_SKIN)
        }
        KW_OSTATNIA_NAZWA = ''
        KW.poz = { x: x + 0.5, y: y, z: z + 0.5 }
        KW.posterunek = { x: x + 0.5, y: y, z: z + 0.5 }
        KW.trasa = null
        kwPisz(out, 'Stoje na ' + x + ' / ' + z + ' y' + y + '.')
        if (KW_SKIN === '') kwPisz(out, kwT('Skore ustaw: /npc edit skin <nick gracza>.'))
        kwPisz(out, kwT('Zabrac: /kowalski cialo usun'))
        kwKoniec(source, out)
        return 1
    }

    var nbt = '{Tags:["' + KW_TAG + '"],' +
              'CustomName:\'{"text":"Kowalski","color":"aqua"}\',' +
              'CustomNameVisible:1b,NoGravity:1b,Invulnerable:1b,ShowArms:1b,' +
              // Lekko uniesione rece i przechylona glowa. Domyslna poza to
              // rece wzdluz tulowia, co wyglada jak manekin w sklepie.
              'Pose:{Head:[-5f,0f,0f],RightArm:[-20f,0f,-10f],LeftArm:[-15f,0f,10f]}}'
    // Na poziomie stop gracza. Wczesniej bylo y+1 i przy NoGravity stojak
    // wisial blok nad ziemia zamiast stac. NoGravity zostaje, zeby nie
    // spadl przy stawianiu z lotu i zeby dalo sie go powiesic przy scianie.
    var ok = kwKomenda(server, 'summon minecraft:armor_stand ' + x + ' ' + y + ' ' + z + ' ' + nbt)
    KW_OSTATNIA_NAZWA = ''
    KW.poz = { x: x + 0.5, y: y, z: z + 0.5 }
    KW.posterunek = { x: x + 0.5, y: y, z: z + 0.5 }
    KW.trasa = null
    if (ok && KW_GLOWA !== '') {
        kwKomenda(server, 'item replace entity @e[tag=' + KW_TAG +
            ',limit=1] armor.head with minecraft:player_head{SkullOwner:{Id:[I;1,1,1,1],' +
            'Properties:{textures:[{Value:"' + KW_GLOWA + '"}]}}}')
    }
    if (ok) {
        kwPisz(out, 'Stoje na ' + x + ' / ' + z + ' y' + y + '.')
        if (KW_GLOWA === '') kwPisz(out, kwT('Glowe zaloz sam albo wklej teksture do KW_GLOWA.'))
        kwPisz(out, kwT('Zabrac: /kowalski cialo usun'))
    } else {
        kwPisz(out, kwT('Nie udalo sie postawic - szczegoly w latest.log.'))
    }
    kwKoniec(source, out)
    return 1
}

function kwZaloz(source) {
    var out = []
    if (KW_GLOWA === '') {
        kwPisz(out, kwT('Nie mam tekstury. Wklej base64 do KW_GLOWA na gorze kowalski.js.'))
        kwPisz(out, kwT('Albo wez glowe do reki i kliknij prawym w stojak - slot jest wolny.'))
        kwKoniec(source, out); return 1
    }
    var nbt = '{SkullOwner:{Id:[I;1,1,1,1],Properties:{textures:[{Value:"' + KW_GLOWA + '"}]}}}'
    var ok = kwKomenda(source.server,
        'item replace entity @e[tag=' + KW_TAG + ',limit=1] armor.head with minecraft:player_head' + nbt)
    kwPisz(out, ok ? 'Zalozone.' : 'Nie poszlo - szczegoly w latest.log.')
    kwKoniec(source, out)
    return 1
}

function kwZabierz(source) {
    var out = []
    kwKomenda(source.server, 'kill @e[tag=' + KW_TAG + ']')
    KW_OSTATNIA_NAZWA = ''
    KW.poz = null; KW.posterunek = null; KW.trasa = null
    kwPisz(out, kwT('Zabrane.'))
    kwKoniec(source, out)
    return 1
}

// -------------------------------------------------------------- komendy

// Galezie osobiste: widzi i odpala tylko ten, kto jest na liscie.
// Brigadier chowa galaz, ktorej requires zwraca falsz - inni OP-owie
// nie zobacza jej nawet w podpowiedziach.
// Kto widzi i uruchamia komendy osobiste. Lista jest w pliku, nie w kodzie,
// zeby dodanie gracza nie wymagalo grzebania w skrypcie:
//   config/kowalski/dostep.json  ->  {"gracze": ["amnezjanin", "ktostam"]}
// Po edycji wystarczy /reload. Gdy pliku nie ma, zostaje lista ponizej.
// Tlumaczenia. Kluczem jest polski tekst, wiec kod zostaje czytelny,
// a brak tlumaczenia po prostu zostawia polski - nigdy pusty czat.
// Plik: config/kowalski/jezyk.json, np. {"Nie pytam.": "Not asking."}
// Szablony biora argumenty przez {0}, {1}...
var KW_PLIK_JEZYK = 'config/kowalski/jezyk.json'
var KW_JEZYK = null
try {
    var jz = JsonIO.read(KW_PLIK_JEZYK)
    if (jz !== null && jz !== undefined) KW_JEZYK = jz
} catch (e) { }

function kwT(tekst) {
    var wynik = '' + tekst
    try {
        if (KW_JEZYK !== null && KW_JEZYK[wynik]) wynik = '' + KW_JEZYK[wynik]
    } catch (e) { }
    for (var i = 1; i < arguments.length; i++) {
        wynik = wynik.split('{' + (i - 1) + '}').join('' + arguments[i])
    }
    return wynik
}

var KW_PLIK_DOSTEP = 'config/kowalski/dostep.json'
var KW_MOI = ['amnezjanin']
try {
    var dst = JsonIO.read(KW_PLIK_DOSTEP)
    if (dst !== null && dst !== undefined && dst.gracze && dst.gracze.length > 0) {
        var lista = []
        for (var di = 0; di < dst.gracze.length; di++) lista.push('' + dst.gracze[di])
        KW_MOI = lista
        console.info('KOWALSKI | dostep z pliku: ' + KW_MOI.join(', '))
    }
} catch (e) { }

// W paczce ten przelacznik stoi na false - nic nie opuszcza serwera, dopoki
// ktos swiadomie nie wlaczy. Na tym serwerze wlasciciel wlaczyl go na stale.
//
// Nie ma komendy 'most'. Brigadier wysyla klientowi cale drzewo komend, wiec
// kazdy widoczny wezel zdradzilby istnienie mostu. Przelacza sie go haslem
// podanym jako tresc pytania - patrz KW_HASLO nizej.
var KW_MOST = false

// Haslo przelaczajace most. Wpisywane jako: /kowalski zapytaj <haslo>
//
// Trzymane w osobnym pliku POZA repozytorium - config/kowalski/klucz.json,
// w postaci {"haslo": "..."}. Dzieki temu kod moze byc publiczny, a haslo nie.
// Gdy pliku nie ma, zostaje wartosc ponizej.
// Puste = przelacznika nie ma wcale. Zadnego domyslnego hasla w kodzie:
// kod jest publiczny, wiec wartosc wpisana tutaj bylaby znana kazdemu.
var KW_PLIK_KLUCZ = 'config/kowalski/klucz.json'
var KW_HASLO = ''
try {
    var kl = JsonIO.read(KW_PLIK_KLUCZ)
    if (kl !== null && kl !== undefined && kl.haslo) KW_HASLO = '' + kl.haslo
} catch (e) { }

function kwMoj(src) {
    try {
        var n = ('' + src.player.getName().getString()).toLowerCase()
        for (var i = 0; i < KW_MOI.length; i++) if (KW_MOI[i].toLowerCase() === n) return true
        return false
    } catch (e) { }
    try { return src.hasPermission(4) } catch (e) { }   // konsola serwera
    return false
}

ServerEvents.commandRegistry(event => {
    var Commands = event.commands
    var Arguments = event.arguments

    event.register(
        Commands.literal('kowalski')
            .requires(src => src.hasPermission(2))
            .executes(ctx => kwBezpiecznie(ctx.source, -1, null))
            .then(Commands.literal('spij')
                .executes(ctx => kwSpij(ctx.source, 0))
                .then(Commands.argument('minut', Arguments.INTEGER.create(event))
                    .executes(ctx => kwSpij(ctx.source, Arguments.INTEGER.getResult(ctx, 'minut')))))
            .then(Commands.literal('zapamietaj')
                .requires(src => kwMoj(src))
                .then(Commands.argument('gdzie', Arguments.BLOCK_POS.create(event))
                    .then(Commands.argument('opis', Arguments.GREEDY_STRING.create(event))
                        .executes(ctx => kwZapamietaj(ctx.source,
                            Arguments.BLOCK_POS.getResult(ctx, 'gdzie'),
                            Arguments.GREEDY_STRING.getResult(ctx, 'opis'))))))
            .then(Commands.literal('zapomnij')
                .requires(src => kwMoj(src))
                .then(Commands.argument('gdzie', Arguments.BLOCK_POS.create(event))
                    .executes(ctx => kwZapomnij(ctx.source,
                        Arguments.BLOCK_POS.getResult(ctx, 'gdzie')))))
            .then(Commands.literal('tablet')
                .requires(src => kwMoj(src))
                .executes(ctx => kwTabletDaj(ctx.source))
                .then(Commands.literal('dodaj')
                    .then(Commands.argument('tresc', Arguments.GREEDY_STRING.create(event))
                        .executes(ctx => kwTabletDodaj(ctx.source,
                            Arguments.GREEDY_STRING.getResult(ctx, 'tresc')))))
                .then(Commands.literal('usun')
                    .then(Commands.argument('nr', Arguments.INTEGER.create(event))
                        .executes(ctx => kwTabletUsun(ctx.source,
                            Arguments.INTEGER.getResult(ctx, 'nr'))))))
            .then(Commands.literal('polka')
                .requires(src => kwMoj(src))
                .executes(ctx => kwPolka(ctx.source)))
            .then(Commands.literal('tomy')
                .requires(src => kwMoj(src))
                .executes(ctx => kwTomy(ctx.source)))
            .then(Commands.literal('spis')
                .requires(src => kwMoj(src))
                .then(Commands.argument('gdzie', Arguments.BLOCK_POS.create(event))
                    .executes(ctx => kwSpis(ctx.source,
                        Arguments.BLOCK_POS.getResult(ctx, 'gdzie')))))
            .then(Commands.literal('pamietnik')
                .requires(src => kwMoj(src))
                .executes(ctx => kwPamietnik(ctx.source)))
            .then(Commands.literal('ksiazki')
                .requires(src => kwMoj(src))
                .executes(ctx => kwKsiazki(ctx.source)))
            .then(Commands.literal('biblioteka')
                .requires(src => kwMoj(src))
                .then(Commands.argument('gdzie', Arguments.BLOCK_POS.create(event))
                    .executes(ctx => kwBiblioteka(ctx.source,
                        Arguments.BLOCK_POS.getResult(ctx, 'gdzie')))))
            .then(Commands.literal('tom')
                .requires(src => kwMoj(src))
                .executes(ctx => kwTom(ctx.source, null))
                .then(Commands.literal('nazwa')
                    .then(Commands.argument('tytul', Arguments.GREEDY_STRING.create(event))
                        .executes(ctx => kwTomNazwa(ctx.source,
                            Arguments.GREEDY_STRING.getResult(ctx, 'tytul')))))
                .then(Commands.argument('temat', Arguments.GREEDY_STRING.create(event))
                    .executes(ctx => kwTom(ctx.source,
                        Arguments.GREEDY_STRING.getResult(ctx, 'temat')))))
            .then(Commands.literal('pulpit')
                .requires(src => kwMoj(src))
                .then(Commands.argument('gdzie', Arguments.BLOCK_POS.create(event))
                    .executes(ctx => kwPulpit(ctx.source,
                        Arguments.BLOCK_POS.getResult(ctx, 'gdzie')))))
            .then(Commands.literal('ksiazka')
                .requires(src => kwMoj(src))
                .executes(ctx => kwKsiazka(ctx.source)))
            .then(Commands.literal('nbt')
                .requires(src => kwMoj(src))
                .executes(ctx => kwNbt(ctx.source)))
            .then(Commands.literal('lista')
                .requires(src => kwMoj(src))
                .executes(ctx => kwListaPokaz(ctx.source))
                .then(Commands.literal('tablica')
                    .then(Commands.argument('gdzie', Arguments.BLOCK_POS.create(event))
                        .executes(ctx => kwListaTablica(ctx.source,
                            Arguments.BLOCK_POS.getResult(ctx, 'gdzie')))))
                .then(Commands.literal('clipboard')
                    .executes(ctx => kwListaClipboard(ctx.source)))
                .then(Commands.literal('zrobione')
                    .then(Commands.argument('nr', Arguments.INTEGER.create(event))
                        .executes(ctx => kwListaZrobione(ctx.source,
                            Arguments.INTEGER.getResult(ctx, 'nr')))))
                .then(Commands.argument('tresc', Arguments.GREEDY_STRING.create(event))
                    .executes(ctx => kwListaDodaj(ctx.source,
                        Arguments.GREEDY_STRING.getResult(ctx, 'tresc')))))
            .then(Commands.literal('sieci')
                .requires(src => kwMoj(src))
                .executes(ctx => kwSieci(ctx.source)))
            .then(Commands.literal('limit')
                .requires(src => kwMoj(src))
                .executes(ctx => kwLimit(ctx.source)))
            .then(Commands.literal('zapytaj')
                .requires(src => kwMoj(src))
                .then(Commands.argument('tresc', Arguments.GREEDY_STRING.create(event))
                    .executes(ctx => kwZapytaj(ctx.source,
                        Arguments.GREEDY_STRING.getResult(ctx, 'tresc')))))
            .then(Commands.literal('szept')
                .requires(src => kwMoj(src))
                .executes(ctx => kwSzept(ctx.source, null))
                .then(Commands.literal('wl').executes(ctx => kwSzept(ctx.source, true)))
                .then(Commands.literal('wyl').executes(ctx => kwSzept(ctx.source, false))))
            .then(Commands.literal('zasada')
                .requires(src => kwMoj(src))
                .executes(ctx => kwZasadyPokaz(ctx.source))
                .then(Commands.argument('tresc', Arguments.GREEDY_STRING.create(event))
                    .executes(ctx => kwZasadaDodaj(ctx.source,
                        Arguments.GREEDY_STRING.getResult(ctx, 'tresc')))))
            .then(Commands.literal('wiedza')
                .requires(src => kwMoj(src))
                .executes(ctx => kwCoWiesz(ctx.source)))
            .then(Commands.literal('dalej')
                .executes(ctx => kwPokaz(ctx.source, KW_WSKAZ_CPU + 1, true)))
            .then(Commands.literal('pokaz')
                .then(Commands.argument('cpu', Arguments.INTEGER.create(event))
                    .executes(ctx => kwPokaz(ctx.source, Arguments.INTEGER.getResult(ctx, 'cpu'), false))))
            .then(Commands.literal('wstawaj')
                .executes(ctx => kwWstawaj(ctx.source)))
            .then(Commands.literal('automat')
                .executes(ctx => kwAutomat(ctx.source, null))
                .then(Commands.literal('wl').executes(ctx => kwAutomat(ctx.source, true)))
                .then(Commands.literal('wyl').executes(ctx => kwAutomat(ctx.source, false))))
            .then(Commands.literal('chodz')
                .executes(ctx => kwChodz(ctx.source)))
            .then(Commands.literal('idz')
                .executes(ctx => kwIdzDoProblemu(ctx.source)))
            .then(Commands.literal('wroc')
                .executes(ctx => kwWroc(ctx.source)))
            .then(Commands.literal('cialo')
                .executes(ctx => kwPostaw(ctx.source))
                .then(Commands.literal('usun')
                    .executes(ctx => kwZabierz(ctx.source)))
                .then(Commands.literal('glowa')
                    .executes(ctx => kwZaloz(ctx.source))))
            .then(Commands.argument('cpu', Arguments.INTEGER.create(event))
                // AE2 w GUI numeruje od 1 - przyjmuje tak samo, zeby nie
                // trzeba bylo w glowie odejmowac jedynki. W srodku dalej indeks.
                .executes(ctx => kwBezpiecznie(ctx.source, Arguments.INTEGER.getResult(ctx, 'cpu') - 1, null))
                .then(Commands.argument('pos', Arguments.BLOCK_POS.create(event))
                    .executes(ctx => kwBezpiecznie(ctx.source,
                        Arguments.INTEGER.getResult(ctx, 'cpu') - 1,
                        Arguments.BLOCK_POS.getResult(ctx, 'pos'))))))
})

function kwSpij(source, minut) {
    var teraz = kwTeraz()
    var out = []
    if (minut <= 0) {
        KW.spiDo = 0
        kwPisz(out, kwT('Dobranoc. Notuje dalej, nie odzywam sie. /kowalski wstawaj'))
    } else {
        KW.spiDo = (teraz >= 0) ? teraz + minut * 1200 : 0
        kwPisz(out, 'Dobranoc na ' + minut + ' min. Notuje i obudze sie sam.')
    }
    kwKoniec(source, out)
    return 1
}

function kwWstawaj(source) {
    KW.spiDo = -1
    var out = []
    if (KW.przegapione.length === 0) {
        kwPisz(out, kwT('Juz nie spie. Nic sie nie dzialo.'))
    } else {
        kwPisz(out, 'Juz nie spie. W tym czasie (' + KW.przegapione.length + '):')
        for (var i = 0; i < KW.przegapione.length; i++) kwPisz(out, '  ' + KW.przegapione[i])
        KW.przegapione = []
    }
    kwKoniec(source, out)
    return 1
}

function kwAutomat(source, wl) {
    var out = []
    if (wl === null) KW.tylkoGracza = !KW.tylkoGracza       // bez argumentu: przelacz
    else KW.tylkoGracza = !wl
    if (KW.tylkoGracza) kwPisz(out, kwT('Automatyki nie pilnuje. Tylko to, co zamowisz sam.'))
    else kwPisz(out, kwT('Pilnuje wszystkiego, lacznie z automatyka. Moze byc gadatliwy.'))
    KW.znane = {}    // czysty start, zeby nie wysypal zaleglosci naraz
    kwKoniec(source, out)
    return 1
}

function kwBezpiecznie(source, nrCpu, pos) {
    try { kwGlowna(source, nrCpu, pos) }
    catch (e) {
        var buf = []
        kwPisz(buf, 'BLAD: ' + e)
        try {
            var j = e.javaException
            if (j !== undefined && j !== null) {
                kwPisz(buf, 'wyjatek: ' + j.getClass().getName() + ': ' + j.getMessage())
                var st = j.getStackTrace()
                for (var i = 0; i < st.length && i < 4; i++) kwPisz(buf, '   at ' + st[i])
            }
        } catch (e2) { }
        kwKoniec(source, buf)
    }
    return 1
}

function kwGlowna(source, nrCpu, pos) {
    var out = []
    var level = source.level
    var p = pos !== null ? pos : kwPos(KW_KOTWICA[0], KW_KOTWICA[1], KW_KOTWICA[2])

    var grid = kwSiec(level, p)
    if (grid === null) {
        kwPisz(out, 'Nie dosiegam sieci z ' + p.getX() + '/' + p.getY() + '/' + p.getZ() + '.')
        kwPisz(out, kwT('Podaj inny blok AE2: /kowalski <nr cpu> <x> <y> <z>'))
        kwKoniec(source, out); return
    }
    var svc = null
    try { svc = grid.getCraftingService() } catch (e) { }
    if (svc === null) { kwPisz(out, kwT('Ta siec nie ma uslugi craftingu.')); kwKoniec(source, out); return }

    var cpus = kwCpus(svc)
    var teraz = kwTeraz()
    if (teraz < 0) kwPisz(out, kwT('(nie dosiegam licznika AE2 - czas bez ruchu nieznany)'))

    if (nrCpu >= 0) { kwSzczegoly(out, cpus, nrCpu, teraz, svc); kwKoniec(source, out); return }

    var zajetych = 0, stoi = 0, linie = []
    for (var i = 0; i < cpus.length; i++) {
        if (!cpus[i].isBusy()) continue
        zajetych++
        var o = kwOcen(cpus[i], teraz)
        if (o === null) { linie.push('[' + (i + 1) + '] ? nie czytam logiki'); continue }
        if (o.stoi) stoi++
        // Jedna linia na procesor. Stan i czas tylko wtedy, gdy cos znacza:
        // przy pracujacym "bez ruchu od 3 s" to szum, przy stojacym - sedno.
        var naglowek = '[' + (i + 1) + '] ' + (o.stoi ? 'STOI ' + kwCzas(o.odkad) : 'robi') +
            ' - ' + kwKrotko(o.cel)
        if (o.kto === 'gracz') naglowek += ' (ty)'
        linie.push(naglowek)
        if (o.stoi) kwBlokery(linie, o.poz, svc, 3)
    }
    // Naglowek az na koncu, zeby znac liczby, ktore ma podac.
    kwPisz(out, '=== ' + cpus.length + ' CPU, ' + zajetych + ' w robocie' +
        (stoi > 0 ? ', ' + stoi + ' STOI' : '') +
        (kwSpi(teraz) ? '  [SPIE]' : '') +
        (KW.tylkoGracza ? '  [tylko gracz]' : '') + ' ===')
    for (var n = 0; n < linie.length; n++) kwPisz(out, linie[n])
    if (zajetych === 0) kwPisz(out, kwT('Nic nie jest w toku.'))
    else kwPisz(out, kwT('Szczegoly: /kowalski <nr>'))
    kwKoniec(source, out)
}

function kwSzczegoly(out, cpus, nr, teraz, svc) {
    if (nr < 0 || nr >= cpus.length) { kwPisz(out, 'Nie ma CPU o numerze ' + (nr + 1)); return }
    if (!cpus[nr].isBusy()) {
        kwPisz(out, 'CPU[' + (nr + 1) + '] nie jest zajety.')
        // Numeracja AE2 w GUI jest INNA niz moja: getCpus() oddaje zbior bez
        // ustalonej kolejnosci, wiec sortuje po pozycji klastra, zeby numery
        // byly stale miedzy wywolaniami. Podpowiadam wiec, ktore sa w robocie.
        var zajete = []
        for (var i = 0; i < cpus.length; i++) {
            if (cpus[i].isBusy()) zajete.push(i + 1)
        }
        if (zajete.length === 0) kwPisz(out, kwT('Zadne zlecenie nie jest w toku.'))
        else {
            kwPisz(out, 'W robocie: ' + zajete.join(', ') + '  (moje numery, nie z GUI AE2)')
            kwPisz(out, kwT('Rozpiska wszystkich: /kowalski'))
        }
        return
    }
    var o = kwOcen(cpus[nr], teraz)
    if (o === null) { kwPisz(out, 'Nie czytam logiki CPU[' + (nr + 1) + '].'); return }

    kwPisz(out, '=== CPU[' + (nr + 1) + ']' + kwWizytowka(cpus[nr]) + ' ' + o.cel + ' ===')
    kwPisz(out, o.werdykt + ', bez ruchu od ' + kwCzas(o.odkad) + ', zlecil: ' + o.kto)
    kwPisz(out, 'surowo: ' + kwSurowo(cpus[nr], o.logic))

    var robione = [], gotowe = 0
    for (var i = 0; i < o.poz.length; i++) {
        if (o.poz[i].czeka > 0 || o.poz[i].wtoku > 0) robione.push(o.poz[i]); else gotowe++
    }
    robione.sort(function (a, b) { return b.czeka - a.czeka })
    kwPisz(out, 'pozycji ' + o.poz.length + ': w obrobce ' + robione.length +
        ', gotowych lub ubocznych ' + gotowe)
    for (var j = 0; j < robione.length && j < 25; j++) {
        var w = robione[j]
        kwPisz(out, '  ' + (w.wtoku > 0 ? '[robi] ' : '[stoi] ') + w.nazwa +
            '  jest=' + w.jest + ', czeka=' + w.czeka + ', w maszynach=' + w.wtoku)
    }
    if (robione.length > 25) kwPisz(out, '  ... i ' + (robione.length - 25) + ' wiecej')
    kwBlokery(out, o.poz, svc, 6)
}

function kwKoniec(source, out) {
    out.forEach(function (l) {
        try { source.sendSystemMessage(Text.of('[KW] ' + l)) } catch (e) { }
    })
}

// --- zasady: odczyt i dopisywanie ---------------------------------------
//
//    /kowalski zasada            -> czyta liste
//    /kowalski zasada <tekst>    -> "Kolejna?" ... (chwila) ... "zapisane."
//
// Zapis do JSON jest natychmiastowy, wiec potwierdzenie idzie przez
// kolejke mowy - inaczej Kowalski odpowiada szybciej, niz czlowiek czyta.

var KW_ZWLOKA_ZAPISU = 35          // ~1,75 s miedzy "Kolejna?" a potwierdzeniem
var KW_MOWA = []                   // [{ kiedy, gracz, tekst }]
var KW_ZEGAR_MOWY = 0

function kwPowiedzPozniej(gracz, tekst, zaTyki) {
    var nazwa = null
    try { nazwa = '' + gracz.getName().getString() } catch (e) { }
    if (nazwa === null) { try { nazwa = '' + gracz.username } catch (e) { } }
    if (nazwa === null) return false
    KW_MOWA.push({ kiedy: KW_ZEGAR_MOWY + zaTyki, gracz: nazwa, tekst: tekst })
    return true
}

// wolane z istniejacego ServerEvents.tick
function kwKolejkaMowy(server) {
    KW_ZEGAR_MOWY++
    if (KW_MOWA.length === 0) return
    var zostaje = []
    for (var i = 0; i < KW_MOWA.length; i++) {
        var p = KW_MOWA[i]
        if (p.kiedy > KW_ZEGAR_MOWY) { zostaje.push(p); continue }
        try {
            var g = server.getPlayerList().getPlayerByName(p.gracz)
            if (g !== null && g !== undefined) g.tell(Text.of('[KW] ' + p.tekst))
        } catch (e) { }
    }
    KW_MOWA = zostaje
}

// --- lista zasad -------------------------------------------------------
// Nie wiadomo z gory, czy JsonIO zwraca natywna tablice czy JsonArray,
// wiec oba warianty maja swoja sciezke.

function kwDlugosc(z) {
    try { if (typeof z.length === 'number') return z.length } catch (e) { }
    try { return z.size() } catch (e) { }
    return 0
}

function kwElement(z, i) {
    try { var v = z[i]; if (v !== undefined && v !== null) return v } catch (e) { }
    try { return z.get(i) } catch (e) { }
    return null
}

function kwTekstZasady(el) {
    if (el === null) return null
    var v = kwPole(el, 'mowi')
    if (v === null) v = kwPole(el, 'tekst')
    if (v === null) return null
    try { if (v.getAsString) return '' + v.getAsString() } catch (e) { }
    return '' + v
}

function kwZasady() {
    var z = kwPole(kwWczytaj(), 'zasady')
    if (z === null) return null
    var lista = []
    var n = kwDlugosc(z)
    for (var i = 0; i < n; i++) {
        var t = kwTekstZasady(kwElement(z, i))
        lista.push(t === null ? '(nieczytelny wpis)' : t)
    }
    return lista
}

// --- pytanie do Claude'a ------------------------------------------------
// Kowalski nie uruchamia niczego sam: zostawia plik, watcher go podnosi.
var KW_PLIK_PYT = 'config/kowalski/pytanie.json'
var KW_PLIK_ODP = 'config/kowalski/odpowiedz.json'
var KW_PYT_ID = null
var KW_PYT_GRACZ = null
var KW_PYT_OD = 0
var KW_PYT_PELNA = null
var KW_PYT_CZEKAM = 3600        // trzy minuty - czytanie wnioskow i eksportu trwa

// Slowa, ktore nic nie wnosza do wyszukiwania - inaczej "jak" i "czy"
// dopasowalyby kazdy rozdzial.
var KW_PUSTE = ['jak','czy','co','gdzie','kiedy','ile','dlaczego','mam','masz','jest','sa',
                'nie','tak','and','the','for','ten','ta','to','tego','tym','sie','sobie',
                'moze','mozna','bedzie','byl','byla','juz','tez','ale','lub','albo','oraz',
                'przy','przez','dla','pod','nad','bez','jaki','jaka','jakie','ktory','ktora']

// Podkreslenia znikaja, zeby "netherstar" trafialo w "nether_star".
function kwNorm(tekst) {
    return ('' + tekst).toLowerCase().split('_').join('')
        .replace(/[^a-z0-9ąćęłńóśźż]+/g, ' ')
}

function kwIle(stog, igla) {
    var n = 0, i = stog.indexOf(igla)
    while (i >= 0 && n < 4) { n++; i = stog.indexOf(igla, i + 1) }
    return n
}

function kwSlowa(tekst) {
    var w = kwNorm(tekst).split(' ')
    var out = []
    for (var i = 0; i < w.length; i++) {
        if (w[i].length < 3) continue
        if (KW_PUSTE.indexOf(w[i]) >= 0) continue
        if (out.indexOf(w[i]) < 0) out.push(w[i])
    }
    return out
}

// Fragment rozdzialu wokol pierwszego trafionego slowa - zeby odpowiedz
// byla konkretem, a nie poczatkiem tomu.
function kwFragment(tekst, slowa, dlugosc) {
    var low = ('' + tekst).toLowerCase()
    var poz = -1
    for (var i = 0; i < slowa.length; i++) {
        var p = low.indexOf(slowa[i])
        if (p >= 0 && (poz < 0 || p < poz)) poz = p
    }
    if (poz < 0) poz = 0
    var od = Math.max(0, poz - 40)
    var kropka = tekst.lastIndexOf('. ', poz)
    if (kropka > od) od = kropka + 2
    var frag = tekst.substring(od, od + dlugosc)
    if (od + dlugosc < tekst.length) frag = frag + '...'
    return frag
}

// Przeszukanie wlasnych zapiskow. Zwraca null, gdy nic nie pasuje.
function kwBibliotekaSzukaj(pytanie) {
    var slowa = kwSlowa(pytanie)
    if (slowa.length === 0) return null
    var tomy = kwArchiwumStan()
    var naj = null
    // Od najnowszych: przy remisie wygrywa pozniejszy rozdzial, bo
    // sprostowania i nowsze ustalenia maja bic stara wersje.
    for (var t = tomy.length - 1; t >= 0; t--) {
        var tom = tomy[t]
        var roz = tom.rozdzialy || []
        var glowa = kwNorm(('' + tom.tytul) + ' ' + ('' + (tom.opis || '')))
        for (var r = roz.length - 1; r >= 0; r--) {
            var tekst = (typeof roz[r] === 'string') ? roz[r] : ('' + (roz[r].tekst || ''))
            var low = kwNorm(tekst)
            var pkt = 0
            for (var i = 0; i < slowa.length; i++) {
                pkt += kwIle(low, slowa[i])
                if (glowa.indexOf(slowa[i]) >= 0) pkt += 2
            }
            if (naj === null || pkt > naj.pkt) {
                naj = { pkt: pkt, tom: tom, nr: r + 1, tekst: tekst, slowa: slowa }
            }
        }
    }
    // Ponizej tego progu to przypadkowe zbieznosci, nie odpowiedz.
    if (naj === null || naj.pkt < 3) return null
    return naj
}

function kwMost(source, chce) {
    var out = []
    if (chce === null) {
        kwPisz(out, 'Most do Claude: ' + (KW_MOST ? 'WLACZONY' : 'wylaczony'))
        if (KW_MOST) kwPisz(out, kwT('Pytania i eksport bazy ida na zewnatrz.'))
        else kwPisz(out, kwT('Nic nie opuszcza serwera.'))
        kwKoniec(source, out); return 1
    }
    KW_MOST = !!chce
    if (KW_MOST) {
        kwPisz(out, kwT('Most wlaczony. Od teraz pytanie i stan bazy ida do Claude.'))
    } else {
        kwPisz(out, kwT('Most wylaczony. Nic nie wychodzi na zewnatrz.'))
    }
    console.info('KOWALSKI | most ' + (KW_MOST ? 'WL' : 'WYL'))
    kwKoniec(source, out); return 1
}

function kwZapytaj(source, tekst) {
    var out = []
    var kto = null
    try { kto = '' + source.player.getName().getString() } catch (e) { }
    if (kto === null) { kwPisz(out, kwT('Pytam tylko dla gracza.')); kwKoniec(source, out); return 1 }

    // Easter egg: haslo zamiast pytania przelacza most. Sprawdzane przed
    // wszystkim innym, zeby dzialalo takze przy moscie wylaczonym.
    if (KW_HASLO !== '' && ('' + tekst).trim().toLowerCase() === KW_HASLO.toLowerCase()) {
        return kwMost(source, !KW_MOST)
    }

    if (!KW_MOST) {
        // Zamiast odmowy - szukamy u siebie. Nic nie opuszcza serwera.
        var tr = kwBibliotekaSzukaj(tekst)
        if (tr === null) {
            kwPisz(out, kwT('Nie mam tego w zapiskach. Powiedz mi o tym wiecej.'))
            kwKoniec(source, out); return 1
        }
        var gdzie = (tr.tom.slot >= 0) ? ('polka ' + tr.tom.slot) : 'bez miejsca'
        kwPisz(out, 'Mam to w zapiskach: ' + tr.tom.tytul + ', rozdzial ' + tr.nr + ' (' + gdzie + ').')
        var f = kwFragment(tr.tekst, tr.slowa, 300)
        var linie = kwTnijNaStrony(f)
        for (var li = 0; li < linie.length && li < 3; li++) kwPisz(out, linie[li])
        kwKoniec(source, out); return 1
    }
    if (KW_PYT_ID !== null) { kwPisz(out, kwT('Jeszcze mysle nad poprzednim.')); kwKoniec(source, out); return 1 }

    var id = '' + kwTeraz()
    try {
        JsonIO.write(KW_PLIK_PYT, { id: id, kto: kto, pytanie: '' + tekst })
    } catch (e) {
        kwPisz(out, 'Nie moge odlozyc pytania: ' + e); kwKoniec(source, out); return 1
    }
    KW_PYT_ID = id
    KW_PYT_GRACZ = kto
    KW_PYT_OD = KW_ZEGAR_MOWY        // wlasny licznik tykow, nie zegar AE2

    // Kowalski zabiera ksiazke z pulpitu - pisze w niej, wiec jej tam nie ma.
    try {
        var l0 = kwListaWczytaj()
        var pu0 = (l0.surowy === undefined) ? null : kwPole(l0.surowy, 'pulpit')
        if (pu0 !== null && pu0 !== undefined) {
            var x0 = kwPole(pu0, 'x'), y0 = kwPole(pu0, 'y'), z0 = kwPole(pu0, 'z')
            var kier0 = 'north'
            try {
                var st0 = '' + source.server.overworld().getBlockState(BlockPos(x0 - 0, y0 - 0, z0 - 0))
                var m0 = st0.match(/facing=([a-z]+)/)
                if (m0) kier0 = m0[1]
            } catch (e) { }
            kwKomenda(source.server, 'setblock ' + x0 + ' ' + y0 + ' ' + z0 +
                ' minecraft:lectern[facing=' + kier0 + ',has_book=false,powered=false] replace')
        }
    } catch (e) { }
    kwPisz(out, kwT('Mysle...'))
    kwKoniec(source, out)
    return 1
}

// wolane z ticka razem z kolejka mowy
function kwSprawdzOdpowiedz(server) {
    if (KW_PYT_ID === null) return
    var o = null, blad = null
    try { o = JsonIO.read(KW_PLIK_ODP) } catch (e) { blad = '' + e }

    if (KW_ZEGAR_MOWY - KW_PYT_OD > KW_PYT_CZEKAM) {
        var czemu = 'nie ma pliku odpowiedzi'
        if (blad !== null) czemu = 'nie czytam pliku: ' + blad
        else if (o !== null && o !== undefined) czemu = 'w pliku lezy id ' + kwPole(o, 'id') +
                                                        ', a czekam na ' + KW_PYT_ID
        kwPowiedzDo(server, KW_PYT_GRACZ, 'Nie doczekalem sie - ' + czemu)
        KW_PYT_ID = null; return
    }
    if (o === null || o === undefined) return
    if (('' + kwPole(o, 'id')) !== KW_PYT_ID) return

    var tomTematu = kwPole(o, 'tom')
    try { if (tomTematu !== null && tomTematu.getAsString) tomTematu = tomTematu.getAsString() } catch (e) { }
    var tomOpis = kwPole(o, 'tomOpis')
    try { if (tomOpis !== null && tomOpis.getAsString) tomOpis = tomOpis.getAsString() } catch (e) { }
    var pel = kwPole(o, 'pelna')
    try { if (pel !== null && pel.getAsString) pel = pel.getAsString() } catch (e) { }
    KW_PYT_PELNA = (pel === null) ? null : ('' + pel)
    var linie = kwPole(o, 'linie')
    var n = kwDlugosc(linie)
    for (var i = 0; i < n; i++) {
        var l = kwElement(linie, i)
        try { if (l.getAsString) l = l.getAsString() } catch (e) { }
        kwPowiedzDo(server, KW_PYT_GRACZ, '' + l)
    }
    if (n === 0) kwPowiedzDo(server, KW_PYT_GRACZ, 'Pusta odpowiedz.')
    if (KW_PYT_PELNA !== null && KW_PYT_PELNA.length > 300) {
        var temat = (tomTematu === null) ? '' : ('' + tomTematu)
        if (temat.length > 0) {
            var r = null
            try { r = kwTomDopisz(server, temat, (tomOpis === null ? '' : ('' + tomOpis)), KW_PYT_PELNA) } catch (e) { }
            if (r === null) kwPowiedzDo(server, KW_PYT_GRACZ, '(calosc: /kowalski ksiazka)')
            else kwPowiedzDo(server, KW_PYT_GRACZ,
                (r.nowy ? 'Zakladam tom "' : 'Dopisalem do tomu "') + r.tytul + '", rozdzial ' + r.ile + '.')
        } else {
            var naPulpicie = false
            try { naPulpicie = kwPulpitZapisz(server, KW_PYT_PELNA) } catch (e) { }
            kwPowiedzDo(server, KW_PYT_GRACZ,
                naPulpicie ? 'Napisalem nowy rozdzial.' : '(calosc: /kowalski ksiazka)')
        }
    }
    KW_PYT_ID = null
}

function kwPowiedzDo(server, nazwa, tekst) {
    try {
        var g = server.getPlayerList().getPlayerByName(nazwa)
        if (g !== null && g !== undefined) g.tell(Text.of('[KW] ' + tekst))
    } catch (e) { }
    console.info('KOWALSKI | ' + tekst)
}

// --- mapa podsieci AE2 ---------------------------------------------------
// Osobna podsiec jest nieosiagalna z gridu kotwicy, wiec wchodzimy od blokow:
// przelatujemy chunki wokol bazy, z kazdego block entity probujemy wyciagnac
// wezel, i grupujemy po gridzie. Tak wyszedlby przypadek wiremilla za
// quartz_fiber: patterny sa, tylko w sieci, ktorej terminal nie widzi.
var KW_SIECI_PROMIEN = 10        // w chunkach od kotwicy (10 = 320 blokow)

function kwGridBloku(be) {
    var n = null
    try { n = be.getGridNode(null) } catch (e) { }
    if (n === null || n === undefined) {
        var boki = ['NORTH', 'SOUTH', 'EAST', 'WEST', 'UP', 'DOWN']
        for (var b = 0; b < boki.length && (n === null || n === undefined); b++) {
            try { n = be.getGridNode(Direction[boki[b]]) } catch (e) { }
        }
    }
    if (n === null || n === undefined) return null
    try { return n.getGrid() } catch (e) { return null }
}

function kwSieci(source) {
    var out = []
    var server = source.server
    var lvl = null
    try { lvl = server.overworld() } catch (e) { }
    if (lvl === null) { kwPisz(out, kwT('Nie widze swiata.')); kwKoniec(source, out); return 1 }

    var cx0 = Math.floor(KW_KOTWICA[0] / 16), cz0 = Math.floor(KW_KOTWICA[2] / 16)
    var zrodlo = lvl.getChunkSource()
    var klucze = [], grupy = {}, bezSieci = 0, chunkow = 0

    for (var dx = -KW_SIECI_PROMIEN; dx <= KW_SIECI_PROMIEN; dx++) {
        for (var dz = -KW_SIECI_PROMIEN; dz <= KW_SIECI_PROMIEN; dz++) {
            var cx = cx0 + dx, cz = cz0 + dz
            var ch = null
            try { if (!zrodlo.hasChunk(cx, cz)) continue } catch (e) { }
            try { ch = lvl.getChunk(cx, cz) } catch (e) { continue }
            if (ch === null) continue
            chunkow++
            var mapa = null
            try { mapa = ch.getBlockEntities() } catch (e) { continue }
            var it = mapa.values().iterator()
            while (it.hasNext()) {
                var be = it.next()
                var g = kwGridBloku(be)
                if (g === null) { continue }
                var k = '' + g
                if (!grupy[k]) { grupy[k] = { ile: 0, poz: null, prov: 0, pozProv: null }; klucze.push(k) }
                var gr = grupy[k]
                gr.ile++
                var nazwaKl = ''
                try { nazwaKl = '' + be.getClass().getName() } catch (e) { }
                var bp = null
                try { bp = be.getBlockPos() } catch (e) { }
                var opisPoz = (bp === null) ? '?' :
                    (bp.getX() + ' / ' + bp.getZ() + ' y' + bp.getY())
                if (gr.poz === null) gr.poz = opisPoz
                if (nazwaKl.indexOf('PatternProvider') >= 0 || nazwaKl.indexOf('Interface') >= 0) {
                    gr.prov++
                    if (gr.pozProv === null) gr.pozProv = opisPoz
                }
            }
        }
    }

    // ktory grid jest "glowny" - ten z kotwicy
    var glowny = null
    try {
        var beK = lvl.getBlockEntity(BlockPos(KW_KOTWICA[0], KW_KOTWICA[1], KW_KOTWICA[2]))
        var gK = kwGridBloku(beK)
        if (gK !== null) glowny = '' + gK
    } catch (e) { }

    klucze.sort(function (a, b) { return grupy[b].prov - grupy[a].prov || grupy[b].ile - grupy[a].ile })

    var zProv = 0, drobne = 0
    for (var i = 0; i < klucze.length; i++) {
        if (klucze[i] === glowny) continue
        if (grupy[klucze[i]].prov > 0) zProv++; else drobne++
    }

    var gl = (glowny !== null && grupy[glowny]) ? grupy[glowny] : null
    kwPisz(out, 'Sieci: ' + klucze.length + ' w ' + chunkow + ' chunkach.' +
                (gl === null ? '' : ' Glowna: ' + gl.ile + ' wezlow, ' + gl.prov + ' providerow.'))

    if (zProv === 0) {
        kwPisz(out, kwT('Zadna osobna siec nie ma providerow - nic nie ginie poza terminalem.'))
    } else {
        kwPisz(out, 'Osobne sieci z providerami: ' + zProv + ' (ich patterny sa niewidoczne z terminala)')
        var pok = 0
        for (var j = 0; j < klucze.length && pok < 6; j++) {
            var k3 = klucze[j]
            if (k3 === glowny) continue
            var g3 = grupy[k3]
            if (g3.prov === 0) continue
            pok++
            kwPisz(out, '  ' + g3.prov + ' providerow, ' + g3.ile + ' wezlow, przy ' + g3.pozProv)
        }
        if (zProv > 6) kwPisz(out, '  ...i jeszcze ' + (zProv - 6))
    }
    if (drobne > 0) kwPisz(out, 'Pominieto ' + drobne + ' drobnych sieci bez providerow.')
    kwKoniec(source, out)
    return 1
}

function kwOpisMiejsca2(poz) { return '' }

// --- lista przy komputerze ----------------------------------------------
// Jeden plik w katalogu wymiany: Kowalski dopisuje z gry, watcher dopisuje
// to, co zauwazyl Claude przy okazji odpowiedzi.
var KW_PLIK_LISTA = 'config/kowalski/lista.json'

function kwListaWczytaj() {
    try {
        var o = JsonIO.read(KW_PLIK_LISTA)
        if (o === null || o === undefined) return { pozycje: [], tablica: null }
        var p = kwPole(o, 'pozycje')
        var t = kwPole(o, 'tablica')
        return { pozycje: (p === null ? [] : p), tablica: t, surowy: o }
    } catch (e) { return { pozycje: [], tablica: null } }
}

function kwListaZapisz(l) {
    var ob = { pozycje: l.pozycje }
    if (l.tablica !== null && l.tablica !== undefined) ob.tablica = l.tablica
    JsonIO.write(KW_PLIK_LISTA, ob)
}

// SNBT pozycji listy - wspolne dla przedmiotu i powieszonej tablicy
function kwListaSnbt(l) {
    var n = kwDlugosc(l.pozycje), wpisy = []
    for (var i = 0; i < n && i < 36; i++) {
        var el = kwElement(l.pozycje, i)
        var t = kwPole(el, 'tekst')
        try { if (t.getAsString) t = t.getAsString() } catch (e) { }
        var zr = kwPole(el, 'zrodlo')
        try { if (zr.getAsString) zr = zr.getAsString() } catch (e) { }
        // clipboard ma waskie linijki - dluzsze wpisy sa nieczytelne
        var linia = kwCzysc(t)
        if (linia.length > 38) linia = linia.substring(0, 37) + '~'
        if (('' + zr) === 'kowalski') linia = '* ' + linia
        wpisy.push('{Checked:0b,Text:\'{"text":"' + linia + '"}\'}')
    }
    // szesc pozycji na strone - wiecej nie miesci sie w clipboardzie
    var strony = []
    for (var s = 0; s < wpisy.length; s += 6) {
        strony.push('{Entries:[' + wpisy.slice(s, s + 6).join(',') + ']}')
    }
    if (strony.length === 0) strony.push('{Entries:[]}')
    return { snbt: '{Pages:[' + strony.join(',') + '],Type:1,PreviouslyOpenedPage:0}',
             ile: wpisy.length, wszystkich: n, stron: strony.length }
}

// Odswiezenie powieszonej tablicy, jesli jest zapamietana. Cicho.
// Jak przy pulpicie: samo data merge nie odswieza bloku, wiec stawiamy go
// od nowa z zachowaniem wszystkich wlasciwosci stanu.
function kwClipboardPoloz(server, x, y, z, snbt) {
    // Tylko facing - inne wlasciwosci naleza do innych blokow i psuja setblock
    var stan = 'create:clipboard'
    try {
        var txt = '' + server.overworld().getBlockState(BlockPos(x - 0, y - 0, z - 0))
        if (txt.indexOf('create:clipboard') < 0) {
            console.info('KOWALSKI | tablica: to nie clipboard, tylko ' + txt)
            return -1
        }
        var m = txt.match(/facing=([a-z]+)/)
        if (m) stan = 'create:clipboard[facing=' + m[1] + ']'
    } catch (e) { }
    var cmd = 'setblock ' + x + ' ' + y + ' ' + z + ' ' + stan +
        '{Item:{id:"create:clipboard",Count:1b,tag:' + snbt + '}} replace'
    var wynik = -1
    try { wynik = server.runCommandSilent(cmd) } catch (e) { console.info('KOWALSKI | tablica padla: ' + e) }
    console.info('KOWALSKI | tablica: stan=' + stan + ', dlugosc=' + cmd.length + ', wynik=' + wynik)
    return wynik
}

function kwTablicaOdswiez(server) {
    var l = kwListaWczytaj()
    if (l.tablica === null || l.tablica === undefined) return false
    var x = kwPole(l.tablica, 'x'), y = kwPole(l.tablica, 'y'), z = kwPole(l.tablica, 'z')
    if (x === null || y === null || z === null) return false
    var d = kwListaSnbt(l)
    kwClipboardPoloz(server, x, y, z, d.snbt)
    return true
}

function kwListaPokaz(source) {
    var out = []
    var l = kwListaWczytaj()
    var n = kwDlugosc(l.pozycje)
    if (n === 0) { kwPisz(out, kwT('Lista pusta.')); kwKoniec(source, out); return 1 }
    kwPisz(out, 'Na liscie ' + n + ':')
    for (var i = 0; i < n && i < 12; i++) {
        var el = kwElement(l.pozycje, i)
        var t = kwPole(el, 'tekst')
        try { if (t.getAsString) t = t.getAsString() } catch (e) { }
        var zr = kwPole(el, 'zrodlo')
        try { if (zr.getAsString) zr = zr.getAsString() } catch (e) { }
        kwPisz(out, '  ' + (i + 1) + '. ' + t + (('' + zr) === 'kowalski' ? '  (ja)' : ''))
    }
    if (n > 12) kwPisz(out, '  ...i jeszcze ' + (n - 12))
    kwKoniec(source, out)
    return 1
}

function kwListaDodaj(source, tekst) {
    var out = []
    var l = kwListaWczytaj()
    try {
        l.pozycje.push({ tekst: '' + tekst, zrodlo: 'gracz' })
        kwListaZapisz(l)
        kwPisz(out, 'Dopisane jako ' + kwDlugosc(l.pozycje) + '.')
        try { if (kwTablicaOdswiez(source.server)) kwPisz(out, kwT('Tablica odswiezona.')) } catch (e) { }
    } catch (e) { kwPisz(out, 'Nie dopisalem: ' + e) }
    kwKoniec(source, out)
    return 1
}

function kwListaZrobione(source, nr) {
    var out = []
    var l = kwListaWczytaj()
    var n = kwDlugosc(l.pozycje)
    if (nr < 1 || nr > n) { kwPisz(out, kwT('Nie ma takiej pozycji.')); kwKoniec(source, out); return 1 }
    var nowe = []
    var zdjete = null
    for (var i = 0; i < n; i++) {
        var el = kwElement(l.pozycje, i)
        if (i === (nr - 1)) {
            var t = kwPole(el, 'tekst')
            try { if (t.getAsString) t = t.getAsString() } catch (e) { }
            zdjete = '' + t
            continue
        }
        nowe.push(el)
    }
    try {
        l.pozycje = nowe
        kwListaZapisz(l)
        kwPisz(out, 'Zdjete: ' + zdjete)
        try { kwTablicaOdswiez(source.server) } catch (e) { }
    } catch (e) { kwPisz(out, 'Nie zdjalem: ' + e) }
    kwKoniec(source, out)
    return 1
}

// Podglad NBT trzymanego przedmiotu - do nauki ksztaltu danych
// (clipboard z Create, filtry, cokolwiek). Dluga tresc idzie do logu.
// Lista na clipboard z Create. Nie ruszamy NBT z Rhino - skladamy SNBT
// i oddajemy wanilii przez 'item replace', bo komendy dzialaja pewnie.
function kwCzysc(t) {
    return ('' + t).replace(/\\/g, '').replace(/"/g, '').replace(/'/g, '')
                   .replace(/[\r\n]+/g, ' ')
}

function kwListaClipboard(source) {
    var out = []
    var nick = null
    try { nick = '' + source.player.getName().getString() } catch (e) { }
    if (nick === null) { kwPisz(out, kwT('Tylko z gry.')); kwKoniec(source, out); return 1 }

    var l = kwListaWczytaj()
    var n = kwDlugosc(l.pozycje)
    if (n === 0) { kwPisz(out, kwT('Lista pusta, nie ma co pisac.')); kwKoniec(source, out); return 1 }

    var d = kwListaSnbt(l)
    kwKomenda(source.server,
        'item replace entity ' + nick + ' weapon.mainhand with create:clipboard' + d.snbt)
    kwPisz(out, 'Napisane na clipboardzie: ' + d.ile + ' pozycji.')
    if (d.wszystkich > 36) kwPisz(out, 'Reszta (' + (d.wszystkich - 36) + ') zostala w pliku.')
    kwKoniec(source, out)
    return 1
}

function kwListaTablica(source, bp) {
    var out = []
    var l = kwListaWczytaj()
    l.tablica = { x: bp.getX(), y: bp.getY(), z: bp.getZ() }
    try { kwListaZapisz(l) } catch (e) { kwPisz(out, 'Nie zapisalem miejsca: ' + e); kwKoniec(source, out); return 1 }
    kwPisz(out, 'Tablica: x' + bp.getX() + ' z' + bp.getZ() + ' y' + bp.getY())
    try {
        if (kwTablicaOdswiez(source.server)) kwPisz(out, kwT('Napisane.'))
    } catch (e) { kwPisz(out, 'Nie napisalem: ' + e) }
    kwKoniec(source, out)
    return 1
}

function kwStrony(tekst) {
    var kawalki = kwTnijNaStrony(kwCzysc(tekst).replace(/\n/g, ' '))
    var strony = []
    for (var i = 0; i < kawalki.length && strony.length < 50; i++) {
        strony.push('\'{"text":"' + kawalki[i] + '"}\'')
    }
    return strony
}

// Pamietnik: pisze go wylacznie Kowalski, wiec ksiazka jest podpisana
// i tylko do czytania. Nic z niej nie ginie przy dopisaniu rozdzialu.
function kwKsiazkaSnbt(strony, tytul) {
    return '{title:"' + kwCzysc(tytul) + '",author:"Kowalski",pages:[' + strony.join(',') + ']}'
}

// Ksiega rosnie: kazda odpowiedz to nowy rozdzial. Trzymamy ja w osobnym
// pliku, bo pulpit moze zostac zniszczony, a tresc ma przetrwac.
var KW_PLIK_KSIEGA = 'config/kowalski/ksiega.json'

function kwKsiegaDopisz(tekst, server) {
    var st = kwKsiegaStan()
    st.rozdzialy.push(kwCzysc(tekst).replace(/\n/g, ' '))
    // Zanim tom przestanie sie miescic, odkladamy go sami i zaczynamy nowy.
    if (kwZapelnienie(st).stron >= 46 && server !== undefined && server !== null) {
        var kopia = { rozdzialy: st.rozdzialy, tom: st.tom, slot: st.slot, biblioteka: st.biblioteka }
        if (kwTomSam(server, kopia)) {
            console.info('KOWALSKI | tom ' + (kopia.tom - 1) + ' odlozony sam')
            return kwKsiegaStan().rozdzialy
        }
    }
    while (st.rozdzialy.length > 40) st.rozdzialy.shift()
    try { kwKsiegaZapisz(st) } catch (e) { }
    return st.rozdzialy
}

// Tekst na strony, lamane na spacjach - zeby nie ciac slow w polowie
function kwTnijNaStrony(tekst) {
    var kawalki = [], reszta = '' + tekst
    while (reszta.length > 0) {
        if (reszta.length <= 230) { kawalki.push(reszta); break }
        var ciecie = reszta.lastIndexOf(' ', 230)
        if (ciecie < 120) ciecie = 230          // dlugie slowo: trudno, tniemy
        kawalki.push(reszta.substring(0, ciecie))
        reszta = reszta.substring(ciecie).replace(/^\s+/, '')
    }
    return kawalki
}

// Ile stron zajmie rozdzial
function kwStronRozdzialu(tekst) {
    return kwTnijNaStrony('Rozdzial 00.  ' + tekst).length
}

// Tom dzielimy na ksiazki po 50 stron: tom 1, tom 2, ...
function kwPodzialTomu(rozdzialy) {
    var czesci = [], od = 0, stron = 0
    for (var i = 0; i < rozdzialy.length; i++) {
        var ile = kwStronRozdzialu(rozdzialy[i])
        if (stron + ile > 49 && i > od) { czesci.push({ od: od, do: i - 1 }); od = i; stron = 0 }
        stron += ile
    }
    czesci.push({ od: od, do: rozdzialy.length - 1 })
    return czesci
}

// Strony jednej ksiazki - rozdzialy od..do, chronologicznie
function kwStronyZakresu(rozdzialy, od, doo) {
    var strony = []
    for (var i = od; i <= doo && i < rozdzialy.length; i++) {
        var kawalki = kwTnijNaStrony('Rozdzial ' + (i + 1) + '.  ' + rozdzialy[i])
        for (var j = 0; j < kawalki.length && strony.length < 50; j++) {
            strony.push('\'{"text":"' + kawalki[j] + '"}\'')
        }
    }
    return strony
}

// Rozdzialy ida chronologicznie: najstarszy od pierwszej strony.
// Gdy ksiazka sie nie miesci, odpadaja najstarsze, nie najnowsze.
function kwKsiegaStrony(rozdzialy) {
    var od = 0, stronLacznie = 0
    for (var k = rozdzialy.length - 1; k >= 0; k--) {
        var ile = Math.ceil((rozdzialy[k].length + 16) / 230)
        if (stronLacznie + ile > 50) { od = k + 1; break }
        stronLacznie += ile
    }
    return kwStronyZakresu(rozdzialy, od, rozdzialy.length - 1)
}

// Biblioteka: skrzynia albo polka, na ktora ida zamkniete tomy.
function kwKsiegaStan() {
    var o = null
    try { o = JsonIO.read(KW_PLIK_KSIEGA) } catch (e) { }
    var r = kwPole(o, 'rozdzialy')
    var lista = []
    var n = kwDlugosc(r)
    for (var i = 0; i < n; i++) {
        var el = kwElement(r, i)
        try { if (el.getAsString) el = el.getAsString() } catch (e) { }
        lista.push('' + el)
    }
    var tom = kwPole(o, 'tom'); if (tom === null) tom = 1
    var bib = kwPole(o, 'biblioteka')
    var spis = kwPole(o, 'spis')
    var naPulpicie = kwPole(o, 'naPulpicie')
    try { if (naPulpicie !== null && naPulpicie.getAsString) naPulpicie = naPulpicie.getAsString() } catch (e) { }
    var slot = kwPole(o, 'slot'); if (slot === null) slot = 0
    return { rozdzialy: lista, tom: (tom - 0), biblioteka: bib, slot: (slot - 0), spis: spis,
             naPulpicie: (naPulpicie === null ? '' : ('' + naPulpicie)) }
}

function kwKsiegaZapisz(st) {
    var ob = { rozdzialy: st.rozdzialy, tom: st.tom, slot: st.slot }
    if (st.biblioteka !== null && st.biblioteka !== undefined) ob.biblioteka = st.biblioteka
    if (st.spis !== null && st.spis !== undefined) ob.spis = st.spis
    if (st.naPulpicie) ob.naPulpicie = st.naPulpicie
    JsonIO.write(KW_PLIK_KSIEGA, ob)
}

// Przeglad polek: co i gdzie lezy. Skanujemy bloki wokol gracza,
// bo pokoj Kowalskiego jest maly, a chunki to przesada.
var KW_POLKI_ZASIEG = 24

// Ile miejsca zostalo w biezacym tomie. 50 stron po 230 znakow to sufit
// ksiazki, wiec liczymy tak samo, jak przy skladaniu stron.
function kwZapelnienie(st) {
    var znakow = 0
    for (var i = 0; i < st.rozdzialy.length; i++) {
        znakow += st.rozdzialy[i].length + 16     // naglowek rozdzialu
    }
    var stron = Math.ceil(znakow / 230)
    return { znakow: znakow, stron: stron, proc: Math.round(stron * 100 / 50) }
}

function kwPamietnik(source) {
    var out = []
    var st = kwKsiegaStan()
    var z = kwZapelnienie(st)
    kwPisz(out, 'Tom ' + st.tom + ': ' + st.rozdzialy.length + ' rozdzialow, ' +
                z.stron + ' z 50 stron (' + z.proc + '%)')
    if (st.biblioteka === null || st.biblioteka === undefined) {
        kwPisz(out, kwT('Nie mam gdzie odkladac tomow.'))
    } else if (z.proc >= 80) {
        kwPisz(out, kwT('Zblizam sie do konca. Zamknij tom albo zrobie to sam.'))
    }
    kwKoniec(source, out)
    return 1
}

// Pierwszy wolny slot w pojemniku. -1, gdy pelny albo to nie pojemnik.
function kwWolnySlot(lvl, x, y, z) {
    var be = null
    try { be = lvl.getBlockEntity(BlockPos(x, y, z)) } catch (e) { return -1 }
    if (be === null || be === undefined) return -1
    var ile = -1
    try { ile = be.getContainerSize() } catch (e) { return -1 }
    for (var i = 0; i < ile; i++) {
        try {
            var it = be.getItem(i)
            if (it === null || it === undefined || it.isEmpty()) return i
        } catch (e) { }
    }
    return -1
}

// Zamkniecie tomu bez udzialu gracza - gdy ksiazka sie konczy.
function kwTomSam(server, st) {
    if (st.biblioteka === null || st.biblioteka === undefined) return false
    var lvl = server.overworld()
    var x = kwPole(st.biblioteka, 'x'), y = kwPole(st.biblioteka, 'y'), z = kwPole(st.biblioteka, 'z')
    var slot = kwWolnySlot(lvl, x, y, z)
    if (slot < 0) return false
    var tytulAuto = 'Zapiski, tom ' + st.tom
    var snbt = kwKsiazkaSnbt(kwKsiegaStrony(st.rozdzialy), tytulAuto)
    kwKomenda(server, 'item replace block ' + x + ' ' + y + ' ' + z +
        ' container.' + slot + ' with written_book' + snbt + ' 1')
    kwArchiwumDopisz(tytulAuto, x + '/' + z + ' y' + y, slot, st.rozdzialy)
    st.tom = st.tom + 1
    st.slot = slot + 1
    st.rozdzialy = []
    try { kwKsiegaZapisz(st) } catch (e) { }
    try { kwSpisOdswiez(server) } catch (e) { }
    return true
}

// Archiwum: zamkniety tom zostaje tez jako tekst, zeby dalo sie go
// przeszukac. Ksiazka na polce to egzemplarz do czytania, nie zrodlo.
var KW_PLIK_ARCHIWUM = 'config/kowalski/archiwum.json'

function kwArchiwumDopisz(tytul, poz, slot, rozdzialy) {
    var tomy = []
    try {
        var o = JsonIO.read(KW_PLIK_ARCHIWUM)
        var t = kwPole(o, 'tomy')
        var n = kwDlugosc(t)
        for (var i = 0; i < n; i++) tomy.push(kwElement(t, i))
    } catch (e) { }
    tomy.push({ tytul: '' + tytul, gdzie: '' + poz, slot: slot, rozdzialy: rozdzialy })
    try { JsonIO.write(KW_PLIK_ARCHIWUM, { tomy: tomy }) } catch (e) { }
    return tomy.length
}

// Spis: clipboard, na ktorym Kowalski wypisuje, co gdzie lezy.
// Strona na pojemnik, pozycja na ksiazke.
function kwZbierzKsiazki(lvl, x0, y0, z0, R) {
    var miejsca = []
    for (var dx = -R; dx <= R; dx++) {
        for (var dy = -6; dy <= 6; dy++) {
            for (var dz = -R; dz <= R; dz++) {
                var be = null
                try { be = lvl.getBlockEntity(BlockPos(x0 + dx, y0 + dy, z0 + dz)) } catch (e) { continue }
                if (be === null || be === undefined) continue
                var ile = -1
                try { ile = be.getContainerSize() } catch (e) { continue }
                if (ile <= 0) continue
                var tytuly = []
                for (var i = 0; i < ile; i++) {
                    var it = null
                    try { it = be.getItem(i) } catch (e) { continue }
                    if (it === null || it === undefined) continue
                    var id = ''
                    try { id = '' + it.getItem() } catch (e) { }
                    if (id.indexOf('book') < 0) continue
                    var tag = null
                    try { tag = it.getTag() } catch (e) { }
                    var tyt = '(bez tytulu)'
                    try { if (tag !== null && tag.contains('title')) tyt = '' + tag.getString('title') } catch (e) { }
                    tytuly.push(tyt)
                }
                if (tytuly.length > 0) {
                    miejsca.push({ poz: (x0 + dx) + '/' + (z0 + dz) + ' y' + (y0 + dy), tytuly: tytuly })
                }
            }
        }
    }
    return miejsca
}

// --- tomy tematyczne ----------------------------------------------------
// Kazdy rozdzial trafia do tomu o swoim temacie. Kowalski odklada ten,
// ktory mial na pulpicie, bierze wlasciwy i dopisuje do niego.

function kwArchiwumStan() {
    var tomy = []
    try {
        var o = JsonIO.read(KW_PLIK_ARCHIWUM)
        var t = kwPole(o, 'tomy')
        var n = kwDlugosc(t)
        for (var i = 0; i < n; i++) {
            var el = kwElement(t, i)
            var r = kwPole(el, 'rozdzialy')
            var lista = []
            var m = kwDlugosc(r)
            for (var j = 0; j < m; j++) {
                var x = kwElement(r, j)
                try { if (x.getAsString) x = x.getAsString() } catch (e) { }
                lista.push('' + x)
            }
            var sl = kwPole(el, 'slot')
            var op = kwPole(el, 'opis')
            try { if (op !== null && op.getAsString) op = op.getAsString() } catch (e) { }
            var sl2 = kwPole(el, 'sloty')
            var slotyLista = []
            var ns = kwDlugosc(sl2)
            for (var q = 0; q < ns; q++) slotyLista.push(kwElement(sl2, q) - 0)
            tomy.push({ tytul: '' + kwPole(el, 'tytul'),
                        opis: (op === null ? '' : ('' + op)),
                        sloty: slotyLista,
                        gdzie: '' + (kwPole(el, 'gdzie') || ''),
                        slot: (sl === null ? -1 : (sl - 0)),
                        rozdzialy: lista })
        }
    } catch (e) { }
    return tomy
}

// Maly indeks obok archiwum: same tytuly, liczba rozdzialow i miejsce.
// Watcher czyta najpierw jego, a pelne rozdzialy dopiero gdy sa potrzebne.
var KW_PLIK_TOMY = 'config/kowalski/tomy.json'

function kwArchiwumZapisz(tomy) {
    try { JsonIO.write(KW_PLIK_ARCHIWUM, { tomy: tomy }) } catch (e) { }
    var spis = []
    for (var i = 0; i < tomy.length; i++) {
        spis.push({ tytul: tomy[i].tytul,
                    opis: (tomy[i].opis || ''),
                    rozdzialow: tomy[i].rozdzialy.length,
                    gdzie: tomy[i].gdzie,
                    slot: tomy[i].slot })
    }
    try { JsonIO.write(KW_PLIK_TOMY, { tomy: spis }) } catch (e) { }
}

// Zmiana tytulu tomu lezacego na pulpicie - wraz z jego ksiazkami.
function kwTomNazwa(source, nowy) {
    var out = []
    var st = kwKsiegaStan()
    var byl = st.naPulpicie
    if (!byl) { kwPisz(out, kwT('Na pulpicie nie ma zadnego tomu.')); kwKoniec(source, out); return 1 }

    var tomy = kwArchiwumStan()
    var i = -1
    for (var k = 0; k < tomy.length; k++) if (tomy[k].tytul === byl) i = k
    if (i < 0) { kwPisz(out, 'Nie znajduje tomu "' + byl + '" w archiwum.'); kwKoniec(source, out); return 1 }

    var czysty = kwCzysc(nowy).substring(0, 24)
    tomy[i].tytul = czysty
    try { kwTomNaPolce(source.server, tomy[i]) } catch (e) { }
    kwArchiwumZapisz(tomy)

    st.naPulpicie = czysty
    try { kwKsiegaZapisz(st) } catch (e) { }
    try { kwTomPrzelozenie(source.server, tomy, tomy[i]) } catch (e) { }
    try { kwSpisOdswiez(source.server) } catch (e) { }

    kwPisz(out, '"' + byl + '" to teraz "' + czysty + '".')
    kwKoniec(source, out)
    return 1
}

// Odbudowa calej polki z archiwum: czysci sloty i wpisuje kazdy tom od nowa.
// Potrzebne, gdy archiwum zmienilo sie poza gra - po scaleniu albo porzadkach.
function kwPolka(source) {
    var out = []
    var server = source.server
    var st = kwKsiegaStan()
    var bib = st.biblioteka
    if (bib === null || bib === undefined) {
        kwPisz(out, kwT('Nie wiem, gdzie jest polka. /kowalski biblioteka <x y z>'))
        kwKoniec(source, out); return 1
    }
    var x = kwPole(bib, 'x'), y = kwPole(bib, 'y'), z = kwPole(bib, 'z')
    var lvl = server.overworld()
    var ile = 0
    try { ile = lvl.getBlockEntity(BlockPos(x, y, z)).getContainerSize() } catch (e) { ile = 0 }
    if (ile <= 0) {
        kwPisz(out, 'Na ' + x + ' / ' + z + ' y' + y + ' nie ma polki.')
        kwKoniec(source, out); return 1
    }
    for (var i = 0; i < ile; i++) {
        kwKomenda(server, 'item replace block ' + x + ' ' + y + ' ' + z +
                  ' container.' + i + ' with minecraft:air')
    }
    // Sloty przypisujemy z gory, po kolei. Szukanie wolnego nie dziala tutaj:
    // komendy czyszczace wykonuja sie pozniej niz odczyt zawartosci polki,
    // wiec kwWolnySlot widzialby jeszcze stare ksiazki.
    var tomy = kwArchiwumStan()
    var zapisane = 0
    var wolny = 0
    for (var t = 0; t < tomy.length; t++) {
        var czesci = kwPodzialTomu(tomy[t].rozdzialy).length
        var sl = []
        for (var c = 0; c < czesci; c++) {
            if (wolny >= ile) break
            sl.push(wolny); wolny++
        }
        if (sl.length === 0) { console.info('KOWALSKI | polka pelna przy "' + tomy[t].tytul + '"'); continue }
        tomy[t].sloty = sl
        tomy[t].slot = sl[0]
        if (kwTomNaPolce(server, tomy[t])) zapisane++
    }
    try { kwArchiwumZapisz(tomy) } catch (e) { }
    st.naPulpicie = ''
    try { kwKsiegaZapisz(st) } catch (e) { }
    console.info('KOWALSKI | polka odbudowana: ' + zapisane + ' z ' + tomy.length)
    kwPisz(out, 'Polka odbudowana: ' + zapisane + ' tomow na ' + x + ' / ' + z + ' y' + y + '.')
    for (var k = 0; k < tomy.length && k < 8; k++) {
        kwPisz(out, '  slot ' + tomy[k].slot + '  ' + tomy[k].tytul)
    }
    kwKoniec(source, out)
    return 1
}

function kwTomy(source) {
    var out = []
    var tomy = kwArchiwumStan()
    if (tomy.length === 0) { kwPisz(out, kwT('Nie mam jeszcze zadnego tomu.')); kwKoniec(source, out); return 1 }
    var st = kwKsiegaStan()
    kwPisz(out, 'Tomow: ' + tomy.length)
    for (var i = 0; i < tomy.length && i < 12; i++) {
        var t = tomy[i]
        var gdzie = (st.naPulpicie === t.tytul) ? 'na pulpicie'
                  : (t.slot >= 0 ? 'polka ' + t.slot : 'bez miejsca')
        kwPisz(out, '  ' + t.tytul + '  (' + t.rozdzialy.length + ' rozdz., ' + gdzie + ')')
        if (t.opis) kwPisz(out, '      ' + t.opis)
    }
    if (tomy.length > 12) kwPisz(out, '  ...i jeszcze ' + (tomy.length - 12))
    kwKoniec(source, out)
    return 1
}

// Dopasowanie tematu: najpierw dokladnie, potem po wspolnych slowach.
function kwTomSzukaj(tomy, tytul) {
    var szuk = ('' + tytul).toLowerCase()
    for (var i = 0; i < tomy.length; i++) {
        if (tomy[i].tytul.toLowerCase() === szuk) return i
    }
    var slowa = szuk.split(/[^a-z0-9]+/)
    var naj = -1, najPkt = 0
    for (var j = 0; j < tomy.length; j++) {
        var cel = (tomy[j].tytul + ' ' + (tomy[j].opis || '')).toLowerCase()
        var pkt = 0
        for (var k = 0; k < slowa.length; k++) {
            if (slowa[k].length > 3 && cel.indexOf(slowa[k]) >= 0) pkt++
        }
        if (pkt > najPkt) { najPkt = pkt; naj = j }
    }
    return naj
}

// Przepisuje ksiazke tomu na jego polce (zaklada ja, jesli jeszcze nie ma).
function kwTytulCzesci(tom, nr, ile) {
    return 'Zapiski: ' + tom.tytul + (ile > 1 ? '  tom ' + (nr + 1) : '')
}

function kwTomNaPolce(server, tom) {
    var st = kwKsiegaStan()
    var bib = st.biblioteka
    if (bib === null || bib === undefined) return false
    var x = kwPole(bib, 'x'), y = kwPole(bib, 'y'), z = kwPole(bib, 'z')
    if (x === null) return false

    var czesci = kwPodzialTomu(tom.rozdzialy)
    if (!tom.sloty) tom.sloty = (tom.slot >= 0) ? [tom.slot] : []

    for (var c = 0; c < czesci.length; c++) {
        var slot = (c < tom.sloty.length) ? tom.sloty[c] : -1
        if (slot === null || slot < 0) {
            slot = kwWolnySlot(server.overworld(), x, y, z)
            if (slot < 0) { console.info('KOWALSKI | polka pelna, tom ' + (c + 1) + ' bez miejsca'); break }
            tom.sloty[c] = slot
        }
        kwKomenda(server, 'item replace block ' + x + ' ' + y + ' ' + z +
            ' container.' + slot + ' with written_book' +
            kwKsiazkaSnbt(kwStronyZakresu(tom.rozdzialy, czesci[c].od, czesci[c].do),
                          kwTytulCzesci(tom, c, czesci.length)) + ' 1')
    }
    tom.slot = (tom.sloty.length > 0) ? tom.sloty[0] : -1
    tom.gdzie = x + '/' + z + ' y' + y
    return true
}

// Fizyczne przelozenie: poprzedni tom wraca na swoje miejsce w polce,
// nowy znika z polki i laduje na pulpicie. Dzieki temu puste miejsce
// w skrzyni mowi, ktory tom jest teraz czytany.
function kwTomPrzelozenie(server, tomy, docelowy) {
    var st = kwKsiegaStan()
    var bib = st.biblioteka
    if (bib === null || bib === undefined) {
        console.info('KOWALSKI | przelozenie: brak biblioteki w ksiega.json')
        return false
    }
    var x = kwPole(bib, 'x'), y = kwPole(bib, 'y'), z = kwPole(bib, 'z')
    if (x === null) { console.info('KOWALSKI | przelozenie: biblioteka bez wspolrzednych'); return false }
    console.info('KOWALSKI | przelozenie: polka ' + x + '/' + z + ' y' + y +
                 ', bylo="' + (st.naPulpicie || '') + '", ma byc="' + docelowy.tytul +
                 '", slot=' + docelowy.slot)

    // odlozenie poprzedniego
    var byl = st.naPulpicie
    if (byl && byl !== docelowy.tytul) {
        for (var i = 0; i < tomy.length; i++) {
            if (tomy[i].tytul !== byl) continue
            var cz = kwPodzialTomu(tomy[i].rozdzialy)
            var ost = cz.length - 1
            var sl = (tomy[i].sloty && tomy[i].sloty[ost] >= 0) ? tomy[i].sloty[ost] : tomy[i].slot
            if (sl >= 0) {
                kwKomenda(server, 'item replace block ' + x + ' ' + y + ' ' + z +
                    ' container.' + sl + ' with written_book' +
                    kwKsiazkaSnbt(kwStronyZakresu(tomy[i].rozdzialy, cz[ost].od, cz[ost].do),
                                  kwTytulCzesci(tomy[i], ost, cz.length)) + ' 1')
            }
        }
    }

    // wyjecie docelowego - pusty zostaje slot ostatniej czesci, tej czytanej
    var czD = kwPodzialTomu(docelowy.rozdzialy)
    var ostD = czD.length - 1
    var slotD = (docelowy.sloty && docelowy.sloty[ostD] >= 0) ? docelowy.sloty[ostD] : docelowy.slot
    if (slotD >= 0) {
        var cmd = 'item replace block ' + x + ' ' + y + ' ' + z +
                  ' container.' + slotD + ' with air'
        var w = -1
        try { w = server.runCommandSilent(cmd) } catch (e) { }
        console.info('KOWALSKI | przelozenie: oproznienie slotu ' + slotD + ' -> ' + w)
    }

    st.naPulpicie = docelowy.tytul
    try { kwKsiegaZapisz(st) } catch (e) { }
    return true
}

// Rozdzial do tomu o danym temacie; ten tom laduje tez na pulpicie.
function kwTomDopisz(server, tytul, opis, tekst) {
    var tomy = kwArchiwumStan()
    var i = kwTomSzukaj(tomy, tytul)
    var nowy = (i < 0)
    if (nowy) {
        tomy.push({ tytul: '' + tytul, opis: ('' + (opis || '')), gdzie: '', slot: -1, sloty: [], rozdzialy: [] })
        i = tomy.length - 1
    }
    var tom = tomy[i]
    if (opis && ('' + opis).length > 0 && !tom.opis) tom.opis = '' + opis
    tom.rozdzialy.push(kwCzysc(tekst).replace(/\n/g, ' '))

    try { kwTomNaPolce(server, tom) } catch (e) { }
    try { kwTomPrzelozenie(server, tomy, tom) } catch (e) { }
    kwArchiwumZapisz(tomy)

    try {
        var l = kwListaWczytaj()
        var pu = (l.surowy === undefined) ? null : kwPole(l.surowy, 'pulpit')
        if (pu !== null && pu !== undefined) {
            var czP = kwPodzialTomu(tom.rozdzialy)
            var ostP = czP.length - 1
            kwPulpitPoloz(server, kwPole(pu, 'x'), kwPole(pu, 'y'), kwPole(pu, 'z'),
                kwKsiazkaSnbt(kwStronyZakresu(tom.rozdzialy, czP[ostP].od, czP[ostP].do),
                              kwTytulCzesci(tom, ostP, czP.length)))
        }
    } catch (e) { }
    try { kwSpisOdswiez(server) } catch (e) { }
    return { tytul: tom.tytul, nowy: nowy, ile: tom.rozdzialy.length }
}

function kwSpisZapisz(server, x, y, z, miejsca) {
    var strony = []
    for (var m = 0; m < miejsca.length && strony.length < 8; m++) {
        var wpisy = []
        wpisy.push('{Checked:0b,Text:\'{"text":"' + kwCzysc(miejsca[m].poz) + '"}\'}')
        for (var t = 0; t < miejsca[m].tytuly.length && t < 10; t++) {
            wpisy.push('{Checked:0b,Text:\'{"text":"' + kwCzysc(miejsca[m].tytuly[t]) + '"}\'}')
        }
        strony.push('{Entries:[' + wpisy.join(',') + ']}')
    }
    if (strony.length === 0) strony.push('{Entries:[{Checked:0b,Text:\'{"text":"pusto"}\'}]}')
    kwClipboardPoloz(server, x, y, z,
        '{Pages:[' + strony.join(',') + '],Type:1,PreviouslyOpenedPage:0}')
    return strony.length
}

function kwSpis(source, bp) {
    var out = []
    var st = kwKsiegaStan()
    st.spis = { x: bp.getX(), y: bp.getY(), z: bp.getZ() }
    try {
        var ob = { rozdzialy: st.rozdzialy, tom: st.tom, slot: st.slot, spis: st.spis }
        if (st.biblioteka !== null && st.biblioteka !== undefined) ob.biblioteka = st.biblioteka
        JsonIO.write(KW_PLIK_KSIEGA, ob)
    } catch (e) { kwPisz(out, 'Nie zapisalem: ' + e); kwKoniec(source, out); return 1 }

    var lvl = source.server.overworld()
    var miejsca = kwZbierzKsiazki(lvl, bp.getX(), bp.getY(), bp.getZ(), KW_POLKI_ZASIEG)
    var ile = kwSpisZapisz(source.server, bp.getX(), bp.getY(), bp.getZ(), miejsca)
    kwPisz(out, 'Spis: ' + ile + ' stron, ' + miejsca.length + ' miejsc z ksiazkami.')
    kwKoniec(source, out)
    return 1
}

function kwSpisOdswiez(server) {
    var st = kwKsiegaStan()
    var sp = st.spis
    if (sp === null || sp === undefined) return false
    var x = kwPole(sp, 'x'), y = kwPole(sp, 'y'), z = kwPole(sp, 'z')
    if (x === null) return false
    var lvl = server.overworld()
    kwSpisZapisz(server, x, y, z, kwZbierzKsiazki(lvl, x - 0, y - 0, z - 0, KW_POLKI_ZASIEG))
    return true
}

function kwKsiazki(source) {
    var out = []
    var gracz = null
    try { gracz = source.player } catch (e) { }
    if (gracz === null) { kwPisz(out, kwT('Tylko z gry.')); kwKoniec(source, out); return 1 }
    var lvl = source.server.overworld()
    var x0 = Math.floor(gracz.x), y0 = Math.floor(gracz.y), z0 = Math.floor(gracz.z)
    var R = KW_POLKI_ZASIEG
    var znalezione = 0, pustych = 0

    for (var dx = -R; dx <= R; dx++) {
        for (var dy = -6; dy <= 6; dy++) {
            for (var dz = -R; dz <= R; dz++) {
                var be = null
                try { be = lvl.getBlockEntity(BlockPos(x0 + dx, y0 + dy, z0 + dz)) } catch (e) { continue }
                if (be === null || be === undefined) continue
                var ile = -1
                try { ile = be.getContainerSize() } catch (e) { continue }
                if (ile <= 0) continue

                var tytuly = []
                for (var i = 0; i < ile; i++) {
                    var it = null
                    try { it = be.getItem(i) } catch (e) { continue }
                    if (it === null || it === undefined) continue
                    var id = ''
                    try { id = '' + it.getItem() } catch (e) { }
                    if (id.indexOf('book') < 0) continue
                    var tag = null
                    try { tag = it.getTag() } catch (e) { }
                    var tyt = '(bez tytulu)'
                    try { if (tag !== null && tag.contains('title')) tyt = '' + tag.getString('title') } catch (e) { }
                    tytuly.push(tyt)
                }
                if (tytuly.length === 0) { pustych++; continue }
                znalezione++
                if (znalezione <= 8) {
                    kwPisz(out, (x0 + dx) + ' / ' + (z0 + dz) + ' y' + (y0 + dy) + ':')
                    for (var t = 0; t < tytuly.length && t < 6; t++) kwPisz(out, '   ' + tytuly[t])
                    if (tytuly.length > 6) kwPisz(out, '   ...i ' + (tytuly.length - 6))
                }
            }
        }
    }
    if (znalezione === 0) kwPisz(out, 'W zasiegu ' + R + ' blokow nie ma zadnej ksiazki.')
    else {
        kwPisz(out, 'Pojemnikow z ksiazkami: ' + znalezione + (znalezione > 8 ? ' (pokazalem 8)' : ''))
        if (pustych > 0) kwPisz(out, 'Pustych pojemnikow obok: ' + pustych)
    }
    kwKoniec(source, out)
    return 1
}

function kwBiblioteka(source, bp) {
    var out = []
    var st = kwKsiegaStan()
    st.biblioteka = { x: bp.getX(), y: bp.getY(), z: bp.getZ() }
    try { kwKsiegaZapisz(st) } catch (e) { kwPisz(out, 'Nie zapisalem: ' + e); kwKoniec(source, out); return 1 }
    kwPisz(out, 'Biblioteka: x' + bp.getX() + ' z' + bp.getZ() + ' y' + bp.getY())
    kwPisz(out, 'Tom ' + st.tom + ' w toku, ' + st.rozdzialy.length + ' rozdzialow.')
    kwKoniec(source, out)
    return 1
}

function kwTom(source, temat) {
    var out = []
    // Zabezpieczenie: "tom nazwa X" ma zmieniac tytul, nie zamykac tomu,
    // nawet gdyby galaz 'nazwa' nie zlapala.
    if (temat !== null && temat !== undefined) {
        var m = ('' + temat).match(/^\s*nazwa\s+(.+)$/i)
        if (m) return kwTomNazwa(source, m[1])
    }
    var st = kwKsiegaStan()
    if (st.rozdzialy.length === 0) { kwPisz(out, kwT('Pusty tom, nie ma co zamykac.')); kwKoniec(source, out); return 1 }
    if (st.biblioteka === null || st.biblioteka === undefined) {
        kwPisz(out, kwT('Nie wiem, gdzie odlozyc. Najpierw /kowalski biblioteka <x y z>'))
        kwKoniec(source, out); return 1
    }
    var x = kwPole(st.biblioteka, 'x'), y = kwPole(st.biblioteka, 'y'), z = kwPole(st.biblioteka, 'z')
    var tytul = (temat === null || temat === undefined || ('' + temat).length === 0)
        ? ('Zapiski, tom ' + st.tom) : ('Zapiski: ' + temat)
    var snbt = kwKsiazkaSnbt(kwKsiegaStrony(st.rozdzialy), tytul)
    var slot = kwWolnySlot(source.server.overworld(), x, y, z)
    if (slot < 0) { kwPisz(out, kwT('Polka pelna - zrob miejsce albo wskaz inna.')); kwKoniec(source, out); return 1 }
    kwKomenda(source.server, 'item replace block ' + x + ' ' + y + ' ' + z +
        ' container.' + slot + ' with written_book' + snbt + ' 1')
    kwArchiwumDopisz(tytul, x + '/' + z + ' y' + y, slot, st.rozdzialy)
    kwPisz(out, '"' + tytul + '" odlozone: ' + st.rozdzialy.length + ' rozdzialow, polka ' + slot + '.')
    st.tom = st.tom + 1
    st.slot = slot + 1
    st.rozdzialy = []
    try { kwKsiegaZapisz(st) } catch (e) { kwPisz(out, 'Ale nie wyczyscilem: ' + e) }
    try { if (kwSpisOdswiez(source.server)) kwPisz(out, kwT('Spis poprawiony.')) } catch (e) { }
    kwPisz(out, kwT('Zaczynam nowy.'))
    kwKoniec(source, out)
    return 1
}

// Pulpit: raz zapamietany lectern, na ktorym laduje kazda nowa odpowiedz.
function kwPulpitZapisz(server, tekst) {
    var l = kwListaWczytaj()
    var pu = (l.surowy === undefined) ? null : kwPole(l.surowy, 'pulpit')
    if (pu === null || pu === undefined) return false
    var x = kwPole(pu, 'x'), y = kwPole(pu, 'y'), z = kwPole(pu, 'z')
    if (x === null || y === null || z === null) return false
    var snbt = kwKsiazkaSnbt(kwKsiegaStrony(kwKsiegaDopisz(tekst, server)), 'Zapiski Kowalskiego')
    kwPulpitPoloz(server, x, y, z, snbt)
    return true
}

// Lectern pokazuje ksiazke tylko przy has_book=true, a samo NBT tego nie
// ustawia. Stawiamy blok od nowa, zachowujac kierunek, w ktory patrzy.
function kwPulpitPoloz(server, x, y, z, snbt) {
    var kier = 'north'
    try {
        var st = '' + server.overworld().getBlockState(BlockPos(x - 0, y - 0, z - 0))
        var m = st.match(/facing=([a-z]+)/)
        if (m) kier = m[1]
    } catch (e) { }
    var cmd = 'setblock ' + x + ' ' + y + ' ' + z +
        ' minecraft:lectern[facing=' + kier + ',has_book=true,powered=false]' +
        '{Book:{id:"minecraft:written_book",Count:1b,tag:' + snbt + '},Page:0} replace'
    var wynik = -1
    try { wynik = server.runCommandSilent(cmd) }
    catch (e) { console.info('KOWALSKI | pulpit padl: ' + e) }
    console.info('KOWALSKI | pulpit: kierunek=' + kier + ', dlugosc=' + cmd.length + ', wynik=' + wynik)
    if (wynik === 0 || wynik === -1) console.info('KOWALSKI | pulpit, komenda: ' + cmd.substring(0, 300))
}

function kwPulpit(source, bp) {
    var out = []
    var l = kwListaWczytaj()
    var ob = { pozycje: l.pozycje }
    if (l.tablica !== null && l.tablica !== undefined) ob.tablica = l.tablica
    ob.pulpit = { x: bp.getX(), y: bp.getY(), z: bp.getZ() }
    try { JsonIO.write(KW_PLIK_LISTA, ob) }
    catch (e) { kwPisz(out, 'Nie zapisalem: ' + e); kwKoniec(source, out); return 1 }
    kwPisz(out, 'Pulpit: x' + bp.getX() + ' z' + bp.getZ() + ' y' + bp.getY())
    try {
        var l2 = kwListaWczytaj()
        var pu2 = (l2.surowy === undefined) ? null : kwPole(l2.surowy, 'pulpit')
        if (pu2 !== null) {
            var x2 = kwPole(pu2, 'x'), y2 = kwPole(pu2, 'y'), z2 = kwPole(pu2, 'z')
            var o2 = null
            try { o2 = JsonIO.read(KW_PLIK_KSIEGA) } catch (e) { }
            var r2 = kwPole(o2, 'rozdzialy')
            var lista2 = []
            var n2 = kwDlugosc(r2)
            for (var i2 = 0; i2 < n2; i2++) {
                var e2 = kwElement(r2, i2)
                try { if (e2.getAsString) e2 = e2.getAsString() } catch (e) { }
                lista2.push('' + e2)
            }
            if (lista2.length > 0) {
                kwPulpitPoloz(source.server, x2, y2, z2,
                    kwKsiazkaSnbt(kwKsiegaStrony(lista2), 'Zapiski Kowalskiego'))
                kwPisz(out, 'Zapiski juz tam leza: ' + lista2.length + ' rozdzialow.')
            }
        }
    } catch (e) { }
    kwKoniec(source, out)
    return 1
}

// Cala odpowiedz jako written_book - czat gubi dlugie wywody.
function kwKsiazka(source) {
    var out = []
    var nick = null
    try { nick = '' + source.player.getName().getString() } catch (e) { }
    if (nick === null) { kwPisz(out, kwT('Tylko z gry.')); kwKoniec(source, out); return 1 }
    if (KW_PYT_PELNA === null) {
        var o = null
        try { o = JsonIO.read(KW_PLIK_ODP) } catch (e) { }
        var pel = kwPole(o, 'pelna')
        try { if (pel !== null && pel.getAsString) pel = pel.getAsString() } catch (e) { }
        if (pel !== null) KW_PYT_PELNA = '' + pel
    }
    if (KW_PYT_PELNA === null || KW_PYT_PELNA.length === 0) {
        kwPisz(out, kwT('Nie mam czego zapisac.')); kwKoniec(source, out); return 1
    }

    var strony = kwStrony(KW_PYT_PELNA)
    kwKomenda(source.server, 'give ' + nick + ' written_book' +
        kwKsiazkaSnbt(strony, 'Zapiski Kowalskiego') + ' 1')
    kwPisz(out, 'Ksiazka gotowa, ' + strony.length + ' stron.')
    kwKoniec(source, out)
    return 1
}

// --- tablet admina ------------------------------------------------------
// Zwykly przedmiot z nasza etykieta w NBT. Prawy klik = raport w kieszeni.
var KW_TABLET_ID = 'minecraft:clock'
var KW_TABLET_ZNACZNIK = 'kowalski_tablet'

function kwTabletDaj(source) {
    var out = []
    var nick = null
    try { nick = '' + source.player.getName().getString() } catch (e) { }
    if (nick === null) { kwPisz(out, kwT('Tylko z gry.')); kwKoniec(source, out); return 1 }
    kwKomenda(source.server, 'give ' + nick + ' ' + KW_TABLET_ID +
        '{' + KW_TABLET_ZNACZNIK + ':1b,display:{Name:\'{"text":"Tablet Kowalskiego",' +
        '"color":"aqua","italic":false}\'},HideFlags:127} 1')
    kwPisz(out, kwT('Masz. Prawy klik - raport.'))
    kwKoniec(source, out)
    return 1
}

// Menu tabletu: pozycje z pliku, kazda to przycisk na czacie.
// Plik: config/kowalski/tablet.json
//   { "pozycje": [ {"opis":"Analiza", "komenda":"/kowalski"},
//                  {"opis":"Co stoi", "komenda":"/kowalski 1"} ] }
var KW_PLIK_TABLET = 'config/kowalski/tablet.json'

function kwTabletMenu(gracz) {
    var poz = null
    try { poz = kwPole(JsonIO.read(KW_PLIK_TABLET), 'pozycje') } catch (e) { }
    var n = kwDlugosc(poz)
    if (n === 0) {
        try { gracz.tell(Text.of('[tablet] Menu puste. /kowalski tablet dodaj <opis> | <komenda>')) } catch (e) { }
        return
    }
    for (var i = 0; i < n && i < 12; i++) {
        var el = kwElement(poz, i)
        var opis = kwPole(el, 'opis'), kom = kwPole(el, 'komenda')
        try { if (opis.getAsString) opis = opis.getAsString() } catch (e) { }
        try { if (kom.getAsString) kom = kom.getAsString() } catch (e) { }
        try {
            gracz.tell(Text.of('  [' + opis + ']').aqua().click('' + kom)
                           .hover(Text.of('' + kom)))
        } catch (e) {
            try { gracz.tell(Text.of('  ' + opis + '  ->  ' + kom)) } catch (e2) { }
        }
    }
}

function kwTabletDodaj(source, tresc) {
    var out = []
    var t = '' + tresc
    var i = t.indexOf('|')
    if (i < 0) { kwPisz(out, kwT('Format: <opis> | <komenda>')); kwKoniec(source, out); return 1 }
    var opis = t.substring(0, i).trim(), kom = t.substring(i + 1).trim()
    if (kom.charAt(0) !== '/') kom = '/' + kom

    var lista = []
    try {
        var poz = kwPole(JsonIO.read(KW_PLIK_TABLET), 'pozycje')
        var n = kwDlugosc(poz)
        for (var j = 0; j < n; j++) lista.push(kwElement(poz, j))
    } catch (e) { }
    lista.push({ opis: opis, komenda: kom })
    try { JsonIO.write(KW_PLIK_TABLET, { pozycje: lista }); kwPisz(out, 'Dodane: ' + opis) }
    catch (e) { kwPisz(out, 'Nie zapisalem: ' + e) }
    kwKoniec(source, out)
    return 1
}

function kwTabletUsun(source, nr) {
    var out = []
    var lista = []
    try {
        var poz = kwPole(JsonIO.read(KW_PLIK_TABLET), 'pozycje')
        var n = kwDlugosc(poz)
        for (var j = 0; j < n; j++) if (j !== (nr - 1)) lista.push(kwElement(poz, j))
    } catch (e) { }
    try { JsonIO.write(KW_PLIK_TABLET, { pozycje: lista }); kwPisz(out, 'Zostalo ' + lista.length + '.') }
    catch (e) { kwPisz(out, 'Nie zapisalem: ' + e) }
    kwKoniec(source, out)
    return 1
}

// Krotki raport do tabletu: stan zlecen, limit pytan, lista, pamietnik.
function kwTabletRaport(gracz) {
    var linie = []
    try {
        var level = gracz.level
        var grid = kwSiec(level, kwPos(KW_KOTWICA[0], KW_KOTWICA[1], KW_KOTWICA[2]))
        var svc = (grid === null) ? null : grid.getCraftingService()
        if (svc === null) linie.push('Sieci nie widze.')
        else {
            var teraz = kwTeraz()
            var cpu = kwCpus(svc)
            var zajete = 0, stoi = 0
            for (var i = 0; i < cpu.length; i++) {
                if (!cpu[i].isBusy()) continue
                var o = kwOcen(cpu[i], teraz)
                if (o === null) continue
                zajete++
                if (o.stoi) stoi++
            }
            linie.push('CPU: ' + zajete + ' w robocie' + (stoi > 0 ? ', ' + stoi + ' STOI' : ''))
        }
    } catch (e) { linie.push('Sieci nie widze: ' + e) }

    try {
        var lim = JsonIO.read('config/kowalski/limit.json')
        if (lim !== null) linie.push('Pytania: ' + kwPole(lim, 'uzyte') + ' z ' + kwPole(lim, 'limit'))
    } catch (e) { }

    try {
        var l = kwListaWczytaj()
        var n = kwDlugosc(l.pozycje)
        if (n > 0) {
            linie.push('Lista: ' + n)
            for (var j = 0; j < n && j < 3; j++) {
                var el = kwElement(l.pozycje, j)
                var t = kwPole(el, 'tekst')
                try { if (t.getAsString) t = t.getAsString() } catch (e) { }
                linie.push('  ' + (j + 1) + '. ' + t)
            }
            if (n > 3) linie.push('  ...i ' + (n - 3))
        } else linie.push('Lista pusta.')
    } catch (e) { }

    try {
        var st = kwKsiegaStan()
        var z = kwZapelnienie(st)
        linie.push('Pamietnik: tom ' + st.tom + ', ' + z.stron + '/50 stron')
    } catch (e) { }

    for (var k = 0; k < linie.length; k++) {
        try { gracz.tell(Text.of('[tablet] ' + linie[k])) } catch (e) { }
    }
}

try {
    ItemEvents.rightClicked(KW_TABLET_ID, event => {
        var it = event.item
        var ma = false
        try { ma = (it.nbt !== null && it.nbt !== undefined && it.nbt.contains(KW_TABLET_ZNACZNIK)) } catch (e) { }
        if (!ma) return
        try { if (!event.player.hasPermissions(2)) return } catch (e) { return }
        kwTabletRaport(event.player)
        try { kwTabletMenu(event.player) } catch (e) { }
    })
} catch (e) {
    console.info('KOWALSKI | tablet nieaktywny: ' + e)
}

function kwNbt(source) {
    var out = []
    var it = null
    try { it = source.player.getMainHandItem() } catch (e) { }
    if (it === null || it === undefined) { kwPisz(out, kwT('Nic nie trzymasz.')); kwKoniec(source, out); return 1 }
    var id = '?', tag = null
    try { id = '' + it.kjs$getId() } catch (e) { try { id = '' + it.getItem() } catch (e2) { } }
    try { tag = it.getTag() } catch (e) { }
    kwPisz(out, 'Przedmiot: ' + id)
    if (tag === null || tag === undefined) { kwPisz(out, kwT('Bez NBT.')); kwKoniec(source, out); return 1 }
    var txt = '' + tag
    kwPisz(out, 'NBT ma ' + txt.length + ' znakow - cale leci do logu.')
    console.info('KOWALSKI NBT | ' + id)
    for (var i = 0; i < txt.length; i += 400) {
        console.info('KOWALSKI NBT | ' + txt.substring(i, i + 400))
    }
    kwKoniec(source, out)
    return 1
}

function kwLimit(source) {
    var out = []
    var o = null
    try { o = JsonIO.read('config/kowalski/limit.json') } catch (e) { }
    if (o === null || o === undefined) {
        kwPisz(out, kwT('Nie pytalem dzis o nic.'))
    } else {
        var u = kwPole(o, 'uzyte'), l = kwPole(o, 'limit'), d = kwPole(o, 'dzien')
        kwPisz(out, 'Pytan dzis: ' + u + ' z ' + l + '  (' + d + ')')
        if ((l - u) <= 3) kwPisz(out, kwT('Zostalo niewiele.'))
    }
    kwKoniec(source, out)
    return 1
}

function kwSzept(source, wl) {
    var out = []
    var kto = null
    try { kto = '' + source.player.getName().getString() } catch (e) { }
    if (wl === null) wl = (KW_SZEPT === null)
    if (wl) {
        if (kto === null) { kwPisz(out, kwT('Szept dziala tylko z gry.')); kwKoniec(source, out); return 1 }
        KW_SZEPT = kto
        kwPisz(out, kwT('Szept wlaczony. Raporty ida tylko do ciebie.'))
    } else {
        KW_SZEPT = null
        kwPisz(out, 'Szept wylaczony. Raporty jak dotad' + (KW_TYLKO_OPOM ? ' (OP-owie).' : '.'))
    }
    kwKoniec(source, out)
    return 1
}

function kwZasadyPokaz(source) {
    var out = []
    var lista = kwZasady()
    if (lista === null) {
        kwPisz(out, kwT('Nie siegam do pliku wiedzy.'))
        if (KW_BLAD_WIEDZY !== null) kwPisz(out, KW_BLAD_WIEDZY)
    } else if (lista.length === 0) {
        kwPisz(out, kwT('Nie mam zadnej zasady.'))
    } else {
        kwPisz(out, 'Mam ' + lista.length + ' zasad:')
        for (var i = 0; i < lista.length; i++) kwPisz(out, '  ' + (i + 1) + '. ' + lista[i])
    }
    kwKoniec(source, out)
    return 1
}

function kwZasadaDodaj(source, tresc) {
    var out = []
    tresc = ('' + tresc).trim()
    if (tresc.length === 0) { kwPisz(out, kwT('Pusta zasada niczego nie wnosi.')); kwKoniec(source, out); return 1 }

    kwPisz(out, kwT('Kolejna?'))
    kwKoniec(source, out)

    var w = kwWczytaj()
    if (w === null) return kwPoZapisie(source, 'nie siegam do pliku wiedzy.',
                                       KW_BLAD_WIEDZY)
    var z = kwPole(w, 'zasady')
    if (z === null) return kwPoZapisie(source, 'nie ma sekcji zasad w pliku.', null)

    var wpis = { gdy: 'zawsze', mowi: tresc, zrodlo: 'gracz' }
    var dodane = false
    try { z.push(wpis); dodane = true } catch (e) { }
    if (!dodane) { try { z.add(JsonIO.toJson(wpis)); dodane = true } catch (e) { } }
    if (!dodane) return kwPoZapisie(source, 'nie umiem dopisac do tej listy.', null)

    try { JsonIO.write(KW_PLIK_WIEDZY, w) }
    catch (e) { return kwPoZapisie(source, 'zapis nie przeszedl: ' + e, null) }

    return kwPoZapisie(source, 'zapisane.', null)
}

// Potwierdzenie z przerwa, gdy komende wydal gracz; z konsoli - od razu.
function kwPoZapisie(source, pierwsza, druga) {
    var gracz = null
    try { gracz = source.player } catch (e) { }
    var przez_kolejke = false
    if (gracz !== null && gracz !== undefined) {
        przez_kolejke = kwPowiedzPozniej(gracz, pierwsza, KW_ZWLOKA_ZAPISU)
        if (przez_kolejke && druga !== null) {
            kwPowiedzPozniej(gracz, druga, KW_ZWLOKA_ZAPISU + 5)
        }
    }
    if (!przez_kolejke) {
        var out = []
        kwPisz(out, pierwsza)
        if (druga !== null) kwPisz(out, druga)
        kwKoniec(source, out)
    }
    return 1
}
