package pl.kowalski.tablet.client;

import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.ResourceLocation;
import pl.kowalski.tablet.KowalskiTablet;

import java.util.List;

public class TabletScreen extends Screen {
    // Tlo rysujemy w polowie rozmiaru tekstury: 720x480 -> 360x240.
    private static final int SZER = 360, WYS = 240;
    private static final ResourceLocation TLO =
            new ResourceLocation(KowalskiTablet.ID, "textures/gui/tapeta.png");

    // Obszar ekranu w obrebie oprawy - tam leza ikony (ulamki tekstury).
    private static final float EL = 0.078f, EG = 0.133f, EP = 0.922f, ED = 0.850f;

    private Konfiguracja.Plik plik;
    private List<Konfiguracja.Ikona> ikony;      // tylko z biezacego folderu
    private String folder = "";                  // "" = pulpit
    private int lewo, gora, bok;

    private int ciagniety = -1;      // ktora ikone trzymamy
    private int chwytX, chwytY;      // uchwyt wzgledem jej rogu
    private boolean ruszona;

    public TabletScreen() { this(""); }

    public TabletScreen(String folder) {
        super(Component.translatable("gui.kowalskitablet.tablet"));
        this.folder = (folder == null) ? "" : folder;
    }

    private List<Konfiguracja.Ikona> wFolderze() {
        var out = new java.util.ArrayList<Konfiguracja.Ikona>();
        for (var i : plik.ikony) {
            String r = (i.rodzic == null) ? "" : i.rodzic;
            if (r.equals(folder)) out.add(i);
        }
        return out;
    }

    @Override
    protected void init() {
        lewo = (this.width - SZER) / 2;
        gora = (this.height - WYS) / 2;
        Konfiguracja.przeladuj();
        plik = Konfiguracja.daj();
        ikony = wFolderze();
        bok = Math.max(12, plik.rozmiar);
    }

    // --- przeliczanie polozen -------------------------------------------
    private int ekranL() { return lewo + Math.round(SZER * EL); }
    private int ekranG() { return gora + Math.round(WYS * EG); }
    private int ekranSzer() { return Math.round(SZER * (EP - EL)); }
    private int ekranWys() { return Math.round(WYS * (ED - EG)); }

    private int px(Konfiguracja.Ikona i) { return ekranL() + Math.round(ekranSzer() * i.x); }
    private int py(Konfiguracja.Ikona i) { return ekranG() + Math.round(ekranWys() * i.y); }

    private float ulamekX(int px) {
        return Math.max(0f, Math.min(1f - (float) bok / ekranSzer(), (px - ekranL()) / (float) ekranSzer()));
    }
    private float ulamekY(int py) {
        return Math.max(0f, Math.min(1f - (float) (bok + 10) / ekranWys(), (py - ekranG()) / (float) ekranWys()));
    }

    private ResourceLocation tekstura(String nazwa) {
        return nazwa.contains(":") ? new ResourceLocation(nazwa)
                : new ResourceLocation(KowalskiTablet.ID, "textures/gui/" + nazwa + ".png");
    }

    // Staly przycisk w rogu - nie siedzi w konfiguracji, zawsze jest.
    private static final int ST_BOK = 16;
    private int stalyX() { return ekranL() + ekranSzer() - ST_BOK - 4; }
    private int stalyY() { return ekranG() + ekranWys() - ST_BOK - 4; }
    private boolean naStalym(int mx, int my) {
        return mx >= stalyX() && mx <= stalyX() + ST_BOK
            && my >= stalyY() && my <= stalyY() + ST_BOK;
    }

    private int pod(int mx, int my) {
        for (int i = ikony.size() - 1; i >= 0; i--) {
            Konfiguracja.Ikona k = ikony.get(i);
            if (k.ikona == null || k.ikona.isBlank()) continue;
            int x = px(k), y = py(k);
            if (mx >= x && mx <= x + bok && my >= y && my <= y + bok) return i;
        }
        return -1;
    }

    // --- rysowanie -------------------------------------------------------
    @Override
    public void render(GuiGraphics g, int mx, int my, float dt) {
        this.renderBackground(g);
        g.blit(TLO, lewo, gora, 0, 0, SZER, WYS, SZER, WYS);

        for (int i = 0; i < ikony.size(); i++) {
            Konfiguracja.Ikona k = ikony.get(i);
            if (k.ikona == null || k.ikona.isBlank()) continue;
            int x = px(k), y = py(k);
            try { g.blit(tekstura(k.ikona), x, y, 0, 0, bok, bok, bok, bok); }
            catch (Exception ignored) { }
            if (k.opis != null && !k.opis.isBlank()) {
                g.drawCenteredString(this.font, k.opis, x + bok / 2, y + bok + 2, 0xCFE6F0);
            }
        }

        if (!folder.isEmpty()) {
            try { g.blit(tekstura("wstecz"), ekranL() + 3, ekranG() + 2, 0, 0, 14, 14, 14, 14); }
            catch (Exception ignored) { }
            g.drawString(this.font, folder, ekranL() + 20, ekranG() + 5, 0xE0C480, false);
        }

        try { g.blit(tekstura("tytul"), stalyX(), stalyY(), 0, 0, ST_BOK, ST_BOK, ST_BOK, ST_BOK); }
        catch (Exception ignored) { }

        super.render(g, mx, my, dt);

        if (naStalym(mx, my)) {
            g.renderTooltip(this.font, Component.literal("Tytul tomu"), mx, my);
        }

        int i = pod(mx, my);
        if (i >= 0) {
            Konfiguracja.Ikona k = ikony.get(i);
            String kom = k.folder() ? "folder"
                       : (k.komenda == null || k.komenda.isBlank()) ? "(brak komendy)" : "/" + k.komenda;
            g.renderTooltip(this.font, Component.literal(kom), mx, my);
        } else {
            g.drawCenteredString(this.font,
                    folder.isEmpty() ? "prawy klik - nowa ikona  |  przeciagnij - przesun"
                                     : "Esc - wyjscie z folderu",
                    lewo + SZER / 2, gora + WYS - 16, 0x6A7A86);
        }
    }

    // --- mysz ------------------------------------------------------------
    @Override
    public boolean mouseClicked(double mxd, double myd, int przycisk) {
        int mx = (int) mxd, my = (int) myd;

        // strzalka powrotu w rogu folderu
        if (!folder.isEmpty() && przycisk == 0
                && mx >= ekranL() + 3 && mx <= ekranL() + 17
                && my >= ekranG() + 2 && my <= ekranG() + 16) {
            if (this.minecraft != null) { this.minecraft.setScreen(new TabletScreen("")); return true; }
        }

        if (przycisk == 0 && naStalym(mx, my) && this.minecraft != null) {
            this.minecraft.setScreen(new TabletAskScreen("kowalski tom nazwa {tekst}", "Tytul tomu"));
            return true;
        }

        int i = pod(mx, my);

        if (przycisk == 1) {                       // prawy: edycja albo nowa
            if (this.minecraft == null) return false;
            if (i >= 0) {
                this.minecraft.setScreen(new TabletEditScreen(plik.ikony.indexOf(ikony.get(i)), folder));
                return true;
            }
            if (mx >= ekranL() && mx <= ekranL() + ekranSzer()
                    && my >= ekranG() && my <= ekranG() + ekranWys()) {
                Konfiguracja.Ikona nowa = new Konfiguracja.Ikona();
                nowa.rodzic = folder;
                nowa.x = ulamekX(mx - bok / 2);
                nowa.y = ulamekY(my - bok / 2);
                plik.ikony.add(nowa);
                Konfiguracja.zapisz(plik);
                this.minecraft.setScreen(new TabletEditScreen(plik.ikony.size() - 1, folder));
                return true;
            }
            return false;
        }

        if (i >= 0) {                              // lewy: chwytamy, moze to ciagniecie
            ciagniety = i;
            ruszona = false;
            chwytX = mx - px(ikony.get(i));
            chwytY = my - py(ikony.get(i));
            return true;
        }
        return super.mouseClicked(mxd, myd, przycisk);
    }

    @Override
    public boolean mouseDragged(double mxd, double myd, int przycisk, double dx, double dy) {
        if (ciagniety >= 0) {
            Konfiguracja.Ikona k = ikony.get(ciagniety);
            k.x = ulamekX((int) mxd - chwytX);
            k.y = ulamekY((int) myd - chwytY);
            if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) ruszona = true;
            return true;
        }
        return super.mouseDragged(mxd, myd, przycisk, dx, dy);
    }

    @Override
    public boolean mouseReleased(double mxd, double myd, int przycisk) {
        if (ciagniety >= 0) {
            Konfiguracja.Ikona k = ikony.get(ciagniety);
            int i = ciagniety;
            ciagniety = -1;
            if (ruszona) { Konfiguracja.zapisz(plik); return true; }
            // bez ruchu = zwykle klikniecie: odpalamy komende
            if (k.folder()) {
                if (this.minecraft != null) {
                    String nazwa = (k.opis == null || k.opis.isBlank()) ? "folder" : k.opis;
                    this.minecraft.setScreen(new TabletScreen(nazwa));
                }
                return true;
            }
            if (k.komenda != null && !k.komenda.isBlank()
                    && this.minecraft != null && this.minecraft.player != null) {
                // komenda z {tekst} najpierw pyta o tresc
                if (k.komenda.contains("{tekst}")) {
                    this.minecraft.setScreen(new TabletAskScreen(k.komenda, k.opis));
                    return true;
                }
                this.onClose();
                this.minecraft.player.connection.sendCommand(Konfiguracja.rozwin(k.komenda));
                return true;
            }
            if (this.minecraft != null) {
                this.minecraft.setScreen(new TabletEditScreen(plik.ikony.indexOf(k), folder));
                return true;
            }
        }
        return super.mouseReleased(mxd, myd, przycisk);
    }

    @Override
    public boolean keyPressed(int klawisz, int skan, int mod) {
        if (klawisz == 256 && !folder.isEmpty() && this.minecraft != null) {   // Esc
            this.minecraft.setScreen(new TabletScreen(""));
            return true;
        }
        return super.keyPressed(klawisz, skan, mod);
    }

    @Override
    public boolean isPauseScreen() { return false; }
}
