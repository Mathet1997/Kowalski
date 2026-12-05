package pl.kowalski.tablet.client;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import net.minecraft.client.Minecraft;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.HitResult;
import net.minecraftforge.fml.loading.FMLPaths;

import java.io.Reader;
import java.io.Writer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Pulpit tabletu: lista ikon z wlasnym polozeniem.
 * Plik: config/kowalskitablet.json - czytany przy kazdym otwarciu okna.
 */
public final class Konfiguracja {

    public static final class Ikona {
        public String ikona = "";      // nazwa pliku z moda albo modid:sciezka
        public String opis = "";       // podpis pod ikona
        public String komenda = "";    // bez ukosnika; {patrzysz} i {ja} sa podstawiane
        public float x = 0.1f;         // polozenie w ulamku szerokosci ekranu tabletu
        public float y = 0.2f;         // ... i wysokosci
        public String typ = "komenda"; // "komenda" albo "folder"
        public String rodzic = "";     // w ktorym folderze lezy ("" = pulpit)

        public boolean folder() { return "folder".equals(typ); }
    }

    public static final class Plik {
        public int rozmiar = 24;       // bok ikony w pikselach
        public List<Ikona> ikony = new ArrayList<>();
    }

    /** Ikony dolaczone do moda - po nich chodzi wybierak w edytorze. */
    public static final String[] WBUDOWANE = {
        "analiza", "sieci", "lista", "pamietnik", "limit", "pokaz", "spis", "zapytaj", "tytul",
        "folder", "folder-otwarty", "plik", "dysk", "dyskietka", "kosz", "drukarka", "koperta",
        "zegar", "kalkulator", "wtyczka", "klodka", "zebatka", "wykres", "ekran", "klucz",
        "karton", "wstecz", "dalej", "swiat", "serwer"
    };

    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
    private static Plik wczytany;

    public static Path sciezka() {
        return FMLPaths.CONFIGDIR.get().resolve("kowalskitablet.json");
    }

    public static Plik daj() {
        if (wczytany == null) przeladuj();
        return wczytany;
    }

    public static void przeladuj() {
        Path p = sciezka();
        try {
            if (Files.notExists(p)) zapisz(domyslne());
            try (Reader r = Files.newBufferedReader(p)) {
                Plik w = GSON.fromJson(r, Plik.class);
                wczytany = (w == null || w.ikony == null) ? domyslne() : w;
                if (wczytany.rozmiar <= 0) wczytany.rozmiar = 24;
            }
        } catch (Exception e) {
            wczytany = domyslne();
        }
    }

    public static void zapisz(Plik p) {
        try (Writer w = Files.newBufferedWriter(sciezka())) {
            GSON.toJson(p, w);
        } catch (Exception ignored) { }
        wczytany = p;
    }

    // Pulpit startuje prawie pusty - jedna ikona, reszte dokladasz sam.
    private static Plik domyslne() {
        Plik p = new Plik();
        Ikona i = new Ikona();
        i.ikona = "analiza"; i.opis = "Analiza"; i.komenda = "kowalski";
        i.x = 0.08f; i.y = 0.18f;
        p.ikony.add(i);

        // w rogu: zmiana tytulu tomu - komenda z {tekst} pyta o tresc
        Ikona t = new Ikona();
        t.ikona = "tytul"; t.opis = "Tytul tomu"; t.komenda = "kowalski tom nazwa {tekst}";
        t.x = 0.88f; t.y = 0.80f;
        p.ikony.add(t);
        return p;
    }

    /** Podstawia {patrzysz} i {ja} na koordynaty. */
    public static String rozwin(String komenda) {
        Minecraft mc = Minecraft.getInstance();
        String patrzysz = "~ ~ ~", ja = "~ ~ ~";
        if (mc.hitResult instanceof BlockHitResult bhr && mc.hitResult.getType() == HitResult.Type.BLOCK) {
            patrzysz = bhr.getBlockPos().getX() + " " + bhr.getBlockPos().getY() + " " + bhr.getBlockPos().getZ();
        }
        if (mc.player != null) {
            ja = mc.player.getBlockX() + " " + mc.player.getBlockY() + " " + mc.player.getBlockZ();
        }
        return komenda.replace("{patrzysz}", patrzysz).replace("{ja}", ja);
    }

    private Konfiguracja() { }
}
