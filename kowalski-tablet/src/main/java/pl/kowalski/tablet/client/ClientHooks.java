package pl.kowalski.tablet.client;

import net.minecraft.client.Minecraft;

public final class ClientHooks {
    public static void otworzTablet() {
        Minecraft.getInstance().setScreen(new TabletScreen());
    }
    private ClientHooks() { }
}
