package pl.kowalski.tablet.client;

import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.client.gui.components.Button;
import net.minecraft.client.gui.components.EditBox;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.network.chat.Component;

/**
 * Okienko na tekst. Ikona, ktorej komenda zawiera {tekst}, najpierw pyta
 * o tresc, a dopiero potem wysyla komende z podstawiona wartoscia.
 */
public class TabletAskScreen extends Screen {

    private final String komenda;      // z {tekst}
    private final String podpis;
    private EditBox pole;

    public TabletAskScreen(String komenda, String podpis) {
        super(Component.literal(podpis == null || podpis.isBlank() ? "Wpisz" : podpis));
        this.komenda = komenda;
        this.podpis = podpis;
    }

    @Override
    protected void init() {
        int x = this.width / 2 - 120, y = this.height / 2 - 10;

        pole = new EditBox(this.font, x, y, 240, 20, Component.literal("tekst"));
        pole.setMaxLength(200);
        pole.setHint(Component.literal("..."));
        addRenderableWidget(pole);
        setInitialFocus(pole);

        addRenderableWidget(Button.builder(Component.literal("Wyslij"), b -> wyslij())
                .bounds(x + 70, y + 30, 50, 20).build());
        addRenderableWidget(Button.builder(Component.literal("Anuluj"),
                b -> { if (this.minecraft != null) this.minecraft.setScreen(new TabletScreen()); })
                .bounds(x + 125, y + 30, 50, 20).build());
    }

    private void wyslij() {
        String t = pole.getValue().trim();
        if (t.isEmpty() || this.minecraft == null || this.minecraft.player == null) return;
        String pelna = Konfiguracja.rozwin(komenda.replace("{tekst}", t));
        this.onClose();
        this.minecraft.player.connection.sendCommand(pelna);
    }

    @Override
    public boolean keyPressed(int klawisz, int skan, int mod) {
        if (klawisz == 257 || klawisz == 335) { wyslij(); return true; }   // Enter
        return super.keyPressed(klawisz, skan, mod);
    }

    @Override
    public void render(GuiGraphics g, int mx, int my, float dt) {
        this.renderBackground(g);
        int x = this.width / 2 - 120, y = this.height / 2 - 10;
        g.fill(x - 12, y - 30, x + 252, y + 60, 0xE0101418);
        g.drawString(this.font, this.title, x, y - 20, 0xE0C480, false);
        super.render(g, mx, my, dt);
    }

    @Override
    public boolean isPauseScreen() { return false; }
}
