package pl.kowalski.tablet;

import net.minecraft.world.item.Item;
import net.minecraftforge.registries.DeferredRegister;
import net.minecraftforge.registries.ForgeRegistries;
import net.minecraftforge.registries.RegistryObject;

public final class ModItems {
    public static final DeferredRegister<Item> ITEMS =
            DeferredRegister.create(ForgeRegistries.ITEMS, KowalskiTablet.ID);

    public static final RegistryObject<Item> TABLET =
            ITEMS.register("tablet", () -> new TabletItem(new Item.Properties().stacksTo(1)));

    private ModItems() { }
}
