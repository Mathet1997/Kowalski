package pl.kowalski.tablet.client;

import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.client.gui.components.Button;
import net.minecraft.client.gui.components.EditBox;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.ResourceLocation;
import pl.kowalski.tablet.KowalskiTablet;

/** Edytor jednej ikony. Zapis idzie prosto do config/kowalskitablet.json. */
public class TabletEditScreen extends Screen {

    private final int nr;
    private final String folder;          // dokad wrocic po zapisie
    private EditBox polOpis, polIkona, polKomenda;

    public TabletEditScreen(int nr) { this(nr, ""); }

    public TabletEditScreen(int nr, String folder) {
        super(Component.literal("Ikona " + (nr + 1)));
        this.nr = nr;
        this.folder = (folder == null) ? "" : folder;
    }

    @Override
    protected void init() {
        var plik = Konfiguracja.daj();
        while (plik.ikony.size() <= nr) plik.ikony.add(new Konfiguracja.Ikona());
        var i = plik.ikony.get(nr);

        int x = this.width / 2 - 110, y = this.height / 2 - 50;

        polOpis = new EditBox(this.font, x, y, 220, 20, Component.literal("opis"));
        polOpis.setMaxLength(40);
        polOpis.setValue(i.opis == null ? "" : i.opis);
        polOpis.setHint(Component.literal("podpis, np. Sieci"));
        addRenderableWidget(polOpis);

        polIkona = new EditBox(this.font, x + 24, y + 30, 172, 20, Component.literal("ikona"));
        polIkona.setMaxLength(90);
        polIkona.setValue(i.ikona == null ? "" : i.ikona);
        polIkona.setHint(Component.literal("nazwa albo modid:sciezka"));
        addRenderableWidget(polIkona);

        addRenderableWidget(Button.builder(Component.literal("<"), b -> przesun(-1))
                .bounds(x, y + 30, 20, 20).build());
        addRenderableWidget(Button.builder(Component.literal(">"), b -> przesun(1))
                .bounds(x + 200, y + 30, 20, 20).build());

        polKomenda = new EditBox(this.font, x, y + 60, 220, 20, Component.literal("komenda"));
        polKomenda.setMaxLength(200);
        polKomenda.setValue(i.komenda == null ? "" : i.komenda);
        polKomenda.setHint(Component.literal("kowalski sieci   {tekst} {patrzysz} {ja}"));
        addRenderableWidget(polKomenda);

        // przelacznik: komenda albo folder
        addRenderableWidget(Button.builder(
                Component.literal(i.folder() ? "Typ: folder" : "Typ: komenda"), b -> {
            i.typ = i.folder() ? "komenda" : "folder";
            Konfiguracja.zapisz(plik);
            if (this.minecraft != null) this.minecraft.setScreen(new TabletEditScreen(nr, folder));
        }).bounds(x, y + 60 + 32, 105, 20).build());

        addRenderableWidget(Button.builder(Component.literal("Zapisz"), b -> {
            i.opis = polOpis.getValue().trim();
            i.ikona = polIkona.getValue().trim();
            i.komenda = polKomenda.getValue().trim();
            Konfiguracja.zapisz(plik);
            wroc();
        }).bounds(x + 110, y + 92, 55, 20).build());

        addRenderableWidget(Button.builder(Component.literal("Usun"), b -> {
            if (nr < plik.ikony.size()) plik.ikony.remove(nr);
            Konfiguracja.zapisz(plik);
            wroc();
        }).bounds(x + 168, y + 92, 52, 20).build());

        addRenderableWidget(Button.builder(Component.literal("Anuluj"), b -> wroc())
                .bounds(x + 110, y + 116, 110, 20).build());
    }

    private void przesun(int krok) {
        String[] w = Konfiguracja.WBUDOWANE;
        String teraz = polIkona.getValue().trim();
        int gdzie = -1;
        for (int k = 0; k < w.length; k++) if (w[k].equals(teraz)) gdzie = k;
        int nowy = (gdzie < 0) ? (krok > 0 ? 0 : w.length - 1)
                               : ((gdzie + krok) % w.length + w.length) % w.length;
        polIkona.setValue(w[nowy]);
    }

    private void wroc() {
        Konfiguracja.przeladuj();
        if (this.minecraft != null) this.minecraft.setScreen(new TabletScreen(folder));
    }

    @Override
    public void render(GuiGraphics g, int mx, int my, float dt) {
        this.renderBackground(g);
        int x = this.width / 2 - 110, y = this.height / 2 - 50;
        g.fill(x - 12, y - 26, x + 232, y + 146, 0xE0101418);
        g.drawString(this.font, this.title, x, y - 18, 0xE0C480, false);

        String n = polIkona == null ? "" : polIkona.getValue().trim();
        if (!n.isBlank()) {
            ResourceLocation rl = n.contains(":") ? new ResourceLocation(n)
                    : new ResourceLocation(KowalskiTablet.ID, "textures/gui/" + n + ".png");
            try { g.blit(rl, x + 240, y + 26, 0, 0, 28, 28, 28, 28); } catch (Exception ignored) { }
        }
        var plik = Konfiguracja.daj();
        if (nr < plik.ikony.size() && plik.ikony.get(nr).folder()) {
            g.drawString(this.font, "opis = nazwa folderu", x, y + 84, 0x8899AA, false);
        }
        super.render(g, mx, my, dt);
    }

    @Override
    public boolean isPauseScreen() { return false; }
}
