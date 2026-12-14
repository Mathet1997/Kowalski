// requires: ae2
//
// /meexport <x> <y> <z>
//
// Odczytuje zawartosc sieci ME przez API AE2 i zapisuje ja do
// <serwer>/claudemc/me_network.json. Na czat trafia tylko podsumowanie.
//
// Kotwica glownej sieci: -12 65 -97 (pierscien kontrolerow y65, x-12..-6 / z-97..-91)
//
// Droga przez API, potwierdzona na zrodlach AE2 forge/1.20.1:
//   GridHelper.getNodeHost(level, pos) -> IInWorldGridNodeHost
//     .getGridNode(dir)                -> IGridNode
//     .getGrid()                       -> IGrid
//     .getStorageService()             -> IStorageService   (metoda domyslna)
//     .getInventory()                  -> MEStorage
//     .getAvailableStacks()            -> KeyCounter  (Iterable<Object2LongMap.Entry<AEKey>>)

const $GridHelper = Java.loadClass('appeng.api.networking.GridHelper');
const $MeBlockPos = Java.loadClass('net.minecraft.core.BlockPos');
const $Direction = Java.loadClass('net.minecraft.core.Direction');
const $IntegerArgumentType = Java.loadClass('com.mojang.brigadier.arguments.IntegerArgumentType');

const ME_OUT_DIR = 'claudemc';
const ME_OUT_FILE = 'me_network.json';

ServerEvents.commandRegistry((event) => {
    const commands = event.commands;

    event.register(
        commands
            .literal('meexport')
            .requires((src) => src.hasPermission(2))
            .then(
                commands.argument('x', $IntegerArgumentType.integer()).then(
                    commands.argument('y', $IntegerArgumentType.integer()).then(
                        commands.argument('z', $IntegerArgumentType.integer()).executes((ctx) =>
                            runMeExport(
                                ctx,
                                $IntegerArgumentType.getInteger(ctx, 'x'),
                                $IntegerArgumentType.getInteger(ctx, 'y'),
                                $IntegerArgumentType.getInteger(ctx, 'z')
                            )
                        )
                    )
                )
            )
    );
});

/**
 * Wypisuje na czat i do logu serwera naraz.
 * @param {any} ctx
 * @param {string} msg
 */
const meSay = (ctx, msg) => {
    try {
        ctx.source.sendSystemMessage(Text.of(msg));
    } catch (e) {
        /* konsola RCON bywa bez odbiorcy - nie przerywamy przez to eksportu */
    }
    console.info('[meexport] ' + msg.replace(/§./g, ''));
};

/**
 * Znajduje wezel sieci na podanej pozycji. Najpierw bez kierunku, potem po scianach.
 * @param {any} level
 * @param {any} pos
 * @returns {any}
 */
const findNode = (level, pos) => {
    const host = $GridHelper.getNodeHost(level, pos);
    if (!host) return null;

    let node = null;
    try {
        node = host.getGridNode(null);
    } catch (e) {
        node = null;
    }
    if (node) return node;

    const dirs = $Direction.values();
    for (let i = 0; i < dirs.length; i++) {
        try {
            node = host.getGridNode(dirs[i]);
        } catch (e) {
            node = null;
        }
        if (node) return node;
    }
    return null;
};

/**
 * @param {any} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @returns {number}
 */
const runMeExport = (ctx, x, y, z) => {
    let level;
    try {
        level = ctx.source.getLevel();
    } catch (e) {
        meSay(ctx, '§cNie moge ustalic wymiaru dla tej komendy.');
        return 0;
    }

    const pos = new $MeBlockPos(x, y, z);
    const node = findNode(level, pos);
    if (!node) {
        meSay(ctx, '§cBrak wezla AE2 na ' + x + ' ' + y + ' ' + z + ' (chunk zaladowany?)');
        return 0;
    }

    let grid, stacks;
    try {
        grid = node.getGrid();
        stacks = grid.getStorageService().getInventory().getAvailableStacks();
    } catch (e) {
        meSay(ctx, '§cAPI AE2 odmowilo: ' + e);
        return 0;
    }

    /** @type {Record<string, { unit: string, perByte: number, count: number }>} */
    const types = {};
    const entries = [];

    try {
        // let i unikalne nazwy: const w tym bloku daje w Rhino 'redeclaration of var'.
        let meIter = stacks.iterator();
        while (meIter.hasNext()) {
            let meEntry = meIter.next();
            let key = meEntry.getKey();
            let amount = meEntry.getLongValue();
            if (amount <= 0) continue;

            let kt = key.getType();
            let tid = String(kt.getId());

            if (!types[tid]) {
                types[tid] = {
                    unit: String(kt.getUnitSymbol()),
                    perByte: kt.getAmountPerByte(),
                    count: 0,
                };
            }
            types[tid].count++;

            entries.push({ t: tid, id: String(key.getId()), n: amount });
        }
    } catch (e) {
        meSay(ctx, '§cBlad przy iteracji po zawartosci: ' + e);
        return 0;
    }

    entries.sort((a, b) => (a.t === b.t ? (a.id < b.id ? -1 : 1) : a.t < b.t ? -1 : 1));

    const payload = {
        generated_at: Math.floor(Date.now() / 1000),
        anchor: [x, y, z],
        dimension: String(level.dimension), // KubeJS: pole z ResourceLocation, nie metoda
        grid_nodes: grid.size(),
        types: types,
        entries: entries,
    };

    let written = null;
    try {
        // java.nio jest zablokowane przez filtr klas KubeJS - zapis przez JsonIO.
        let meOutPath = ME_OUT_DIR + '/' + ME_OUT_FILE;
        JsonIO.write(meOutPath, payload);
        written = meOutPath;
    } catch (e) {
        meSay(ctx, '§eNie udalo sie zapisac pliku: ' + e);
    }

    const parts = [];
    for (const tid in types) {
        parts.push(tid + ': ' + types[tid].count);
    }

    meSay(
        ctx,
        '§a[ClaudeMC] siec ' +
            x +
            ' ' +
            y +
            ' ' +
            z +
            ' §7| wezlow: §f' +
            grid.size() +
            ' §7| pozycji: §f' +
            entries.length +
            ' §7(' +
            parts.join(', ') +
            ')'
    );
    if (written) meSay(ctx, '§7[ClaudeMC] zapisano §f' + written);

    return entries.length;
};
