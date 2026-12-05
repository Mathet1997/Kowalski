package pl.kowalski.tablet;

import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResultHolder;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.Level;
import net.minecraftforge.api.distmarker.Dist;
import net.minecraftforge.fml.DistExecutor;
import pl.kowalski.tablet.client.ClientHooks;

public class TabletItem extends Item {
    public TabletItem(Properties p) { super(p); }

    @Override
    public InteractionResultHolder<ItemStack> use(Level level, Player gracz, InteractionHand reka) {
        ItemStack w = gracz.getItemInHand(reka);
        // Okno rysuje wylacznie klient; na serwerze nie dzieje sie nic.
        if (level.isClientSide) {
            DistExecutor.unsafeRunWhenOn(Dist.CLIENT, () -> ClientHooks::otworzTablet);
        }
        return InteractionResultHolder.sidedSuccess(w, level.isClientSide());
    }
}
