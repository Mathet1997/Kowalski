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

function kwZasadyPokaz(source) {
    var out = []
    var lista = kwZasady()
    if (lista === null) {
        kwPisz(out, 'Nie siegam do ' + KW_PLIK_WIEDZY)
    } else if (lista.length === 0) {
        kwPisz(out, 'Nie mam zadnej zasady. Pierwsza bylaby 1.')
    } else {
        kwPisz(out, 'Mam ' + lista.length + ' zasad:')
        for (var i = 0; i < lista.length; i++) kwPisz(out, '  ' + (i + 1) + '. ' + lista[i])
        kwPisz(out, 'Kolejna bylaby ' + (lista.length + 1) + '.')
    }
    kwKoniec(source, out)
    return 1
}

function kwZasadaDodaj(source, tresc) {
    var out = []
    tresc = ('' + tresc).trim()
    if (tresc.length === 0) { kwPisz(out, 'Pusta zasada niczego nie wnosi.'); kwKoniec(source, out); return 1 }

    kwPisz(out, 'Kolejna?')
    kwKoniec(source, out)

    var w = kwWczytaj()
    if (w === null) return kwPoZapisie(source, 'nie siegam do pliku wiedzy.', null)
    var z = kwPole(w, 'zasady')
    if (z === null) return kwPoZapisie(source, 'nie ma sekcji zasad w pliku.', null)

    var wpis = { gdy: 'zawsze', mowi: tresc, zrodlo: 'gracz' }
    var dodane = false
    try { z.push(wpis); dodane = true } catch (e) { }
    if (!dodane) { try { z.add(JsonIO.toJson(wpis)); dodane = true } catch (e) { } }
    if (!dodane) return kwPoZapisie(source, 'nie umiem dopisac do tej listy.', null)

    try { JsonIO.write(KW_PLIK_WIEDZY, w) }
    catch (e) { return kwPoZapisie(source, 'zapis nie przeszedl: ' + e, null) }

    return kwPoZapisie(source, 'zapisane.', 'Zasada ' + kwDlugosc(z) + ': ' + tresc)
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
