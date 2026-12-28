/*
 * T-237 — catalogue : normalisation des lignes SPARQL, crédit Commons, arrêt au
 * 429, lecture défensive du disque. Aucun accès réseau.
 */
import { describe, expect, it, vi } from "vitest";
import {
  construireRequete,
  HOTES,
  ErreurHttp,
  lireCatalogue,
  lireExtmetadata,
  lireFiche,
  chargerArtIA,
  chargerCredits,
  lireImagesIA,
  completer,
  nomFichierCommons,
  originalTropGros,
  PIXELS_MAX_ORIGINAL,
  TAILLE_MAX_ORIGINAL_OCTETS,
  normaliserLignes,
  rafraichirCatalogue,
  siecleDe,
  texteBrut,
  type LigneSparql,
} from "./fondsCatalogue";
import { FICHES_DEPART } from "./fondsDepart";
import { normaliserReglages } from "./fondsReglages";
import { SOURCES_DEFAUT } from "./fondsChoix";

const c = (value: string) => ({ value });
const ligne = (extra: LigneSparql = {}): LigneSparql => ({
  item: c(`http://${HOTES.wikidata}/entity/Q12418`),
  itemLabel: c("La Joconde"),
  image: c(`http://${HOTES.commons}/wiki/Special:FilePath/Mona%20Lisa.jpg`),
  date: c("1503-01-01T00:00:00Z"),
  ...extra,
});

describe("normalisation", () => {
  it("fusionne les lignes d'un même QID et préfère Wikipédia FR, puis EN, puis Wikidata", () => {
    const [a] = normaliserLignes("peinture", [
      ligne({ createurLabel: c("Léonard"), createur: c(`http://${HOTES.wikidata}/entity/Q762`) }),
      ligne({ createurLabel: c("Autre") }),
    ]);
    expect(a.createur).toBe("Léonard");
    expect(a.epoque).toBe("XVIe");
    expect(a.lien).toBe(`https://${HOTES.wikidata}/wiki/Q12418`);
    expect(a.image).toContain("Special:FilePath/Mona%20Lisa.jpg?width=1920");
    const [en] = normaliserLignes("peinture", [ligne({ enwiki: c(`https://${HOTES.wikipediaEn}/wiki/Mona_Lisa`) })]);
    expect(en.lien).toBe(`https://${HOTES.wikipediaEn}/wiki/Mona_Lisa`);
    const [fr] = normaliserLignes("peinture", [ligne({ enwiki: c(`https://${HOTES.wikipediaEn}/x`), frwiki: c(`https://${HOTES.wikipediaFr}/x`) })]);
    expect(fr.lien).toBe(`https://${HOTES.wikipediaFr}/x`);
  });

  it("n'affiche pas un QID ni un identifiant anonyme comme un nom", () => {
    expect(normaliserLignes("peinture", [ligne({ itemLabel: c("Q12418") })])).toHaveLength(0);
    const [a] = normaliserLignes("sculpture", [ligne({ createurLabel: c(`http://${HOTES.wikidata}/.well-known/genid/abc`) })]);
    expect(a.createur).toBeUndefined();
  });

  it("distingue un site naturel d'un site culturel", () => {
    const l = (genre: string) => ligne({ genreLabel: c(genre) });
    expect(normaliserLignes("merveille", [l("parc national")])[0].famille).toBe("site naturel");
    expect(normaliserLignes("merveille", [l("mosquée")])[0].famille).toBe("architecture");
  });

  it("siècles", () => {
    expect(siecleDe(1503)).toBe("XVIe");
    expect(siecleDe(1)).toBe("Ier");
    expect(siecleDe(-500)).toBe("Ve av. J.-C.");
    expect(siecleDe(-8000)).toBe("préhistoire");
  });

  it("nom de fichier Commons", () => {
    expect(nomFichierCommons(`http://${HOTES.commons}/wiki/Special:FilePath/A%20b_c.jpg`)).toBe("A b c.jpg");
    expect(nomFichierCommons("https://exemple.org/x.jpg")).toBeNull();
  });
});

describe("crédit et licence (extmetadata)", () => {
  it("retire le HTML et suit les redirections", () => {
    expect(texteBrut('<a href="x">Jean &amp; Paul</a>\n<b>Dupont</b>')).toBe("Jean & Paul Dupont");
    const m = lireExtmetadata({
      query: {
        redirects: [{ from: "File:Ancien.jpg", to: "File:Nouveau.jpg" }],
        pages: {
          "1": {
            title: "File:Nouveau.jpg",
            imageinfo: [{ extmetadata: { Artist: { value: "<a>Alice</a>" }, LicenseShortName: { value: "CC BY-SA 4.0" } } }],
          },
        },
      },
    });
    expect(m.get("Ancien.jpg")).toEqual({ credit: "Alice", licence: "CC BY-SA 4.0" });
    expect(m.get("Nouveau.jpg")?.licence).toBe("CC BY-SA 4.0");
  });
});

describe("requêtes", () => {
  it("refuse un QID d'axe qui ne serait pas un QID", () => {
    expect(() => construireRequete("peinture", { type: "mouvement", qid: "Q1 } DROP", libelle: "x", origine: "proche" })).toThrow();
    expect(construireRequete("peinture", { type: "mouvement", qid: "Q37853", libelle: "baroque", origine: "proche" })).toContain("wd:Q37853");
  });

  it("s'arrête au premier 429 et rend l'erreur au lieu de l'avaler", async () => {
    const fetcher = vi.fn(async (url: string) => {
      throw new ErreurHttp(429, url);
    });
    const r = await rafraichirCatalogue({ existant: FICHES_DEPART, axes: [], fetcher, pause: async () => undefined });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(r.erreurs).toHaveLength(1);
    expect(r.ajoutees).toEqual([]);
  });
});

describe("lecture défensive", () => {
  it("rejette une image ou un lien hors Wikimedia", () => {
    const bonne = FICHES_DEPART[0];
    expect(lireFiche(bonne)).not.toBeNull();
    expect(lireFiche({ ...bonne, image: "https://exemple.org/a.jpg" })).toBeNull();
    expect(lireFiche({ ...bonne, lien: `http://${HOTES.wikipediaFr}/x` })).toBeNull();
    expect(lireFiche({ ...bonne, id: "pas-un-qid" })).toBeNull();
    expect(lireCatalogue({ fiches: [bonne, { n: 1 }] }).fiches).toHaveLength(1);
    expect(lireCatalogue(undefined).fiches).toEqual([]);
  });

  it("le catalogue de départ est entièrement valide", () => {
    expect(FICHES_DEPART.length).toBeGreaterThanOrEqual(20);
    for (const f of FICHES_DEPART) expect(lireFiche(f)).not.toBeNull();
    expect(new Set(FICHES_DEPART.map((f) => f.id)).size).toBe(FICHES_DEPART.length);
  });

  it("réglages : défauts, bornes", () => {
    expect(normaliserReglages(undefined)).toEqual({ actif: false, voile: 0.78, decouverte: 0.35, couleurs: true, sources: SOURCES_DEFAUT });
    expect(normaliserReglages({ actif: true, voile: 2, decouverte: 0 })).toEqual({ actif: true, voile: 0.9, decouverte: 0.2, couleurs: true, sources: SOURCES_DEFAUT });
    expect(normaliserReglages({ sources: { lieux: false } }).sources).toEqual({ art: true, ia: true, lieux: false });
    expect(normaliserReglages({ sources: { art: false, ia: false, lieux: false } }).sources).toEqual(SOURCES_DEFAUT);
    expect(normaliserReglages({ voile: "x", decouverte: 0.9 })).toMatchObject({ voile: 0.78, decouverte: 0.6 });
  });
});

describe("hôtes d'image (T-240)", () => {
  it("accepte une image servie par thumb.wikimedia.org, refuse un schéma ou un hôte non sûr", () => {
    const bonne = FICHES_DEPART[0];
    const miniature = `https://${HOTES.miniatures}/wikipedia/commons/thumb/a/ab/X.jpg/250px-X.jpg?utm_source=commons.wikimedia.org`;
    expect(lireFiche({ ...bonne, image: miniature })).not.toBeNull();
    expect(lireFiche({ ...bonne, image: miniature.replace("https:", "http:") })).toBeNull();
    expect(lireFiche({ ...bonne, image: `https://evil.${HOTES.miniatures}/x.jpg` })).toBeNull();
  });
});

describe("original trop gros pour être réduit (T-240)", () => {
  it("applique les seuils de taille et de pixels, sans condamner une dimension inconnue", () => {
    expect(originalTropGros(TAILLE_MAX_ORIGINAL_OCTETS + 1, 100, 100)).toBe(true);
    expect(originalTropGros(TAILLE_MAX_ORIGINAL_OCTETS, 1000, 1000)).toBe(false);
    expect(originalTropGros(1_000, 10_001, PIXELS_MAX_ORIGINAL / 10_000)).toBe(true);
    expect(originalTropGros(1_000, 10_000, PIXELS_MAX_ORIGINAL / 10_000)).toBe(false);
    expect(originalTropGros(undefined, undefined, 5000)).toBe(false);
  });

  it("le rafraîchissement écarte La Nuit étoilée d'origine (696 Mo, 44567×35291) et garde l'autre", async () => {
    const page = (id: number, titre: string, size: number, width: number, height: number) => ({
      [id]: { title: `File:${titre}`, imageinfo: [{ size, width, height, extmetadata: { Artist: { value: "Van Gogh" }, LicenseShortName: { value: "Public domain" } } }] },
    });
    const reponse = { query: { pages: { ...page(1, "Gros.jpg", 696_195_208, 44567, 35291), ...page(2, "Petit.jpg", 5_573_270, 4331, 3346) } } };
    const fetcher = vi.fn(async (_url: string) => new Response(JSON.stringify(reponse)));
    const credits = await chargerCredits(["Gros.jpg", "Petit.jpg"], fetcher);
    expect(fetcher.mock.calls[0][0]).toContain("iiprop=extmetadata%7Csize");
    const brouillon = (fichier: string, id: string) => ({ ...FICHES_DEPART[0], id, fichier, credit: undefined, licence: undefined });
    const fiches = completer(
      [brouillon("Gros.jpg", "Q1"), brouillon("Petit.jpg", "Q2")] as unknown as Parameters<typeof completer>[0],
      credits,
    );
    expect(fiches.map((f) => f.id)).toEqual(["Q2"]);
  });
});

describe("sources d'art (T-252)", () => {
  const image = (extra: Record<string, unknown> = {}) => ({
    id: 42, type: "image", nsfw: false, nsfwLevel: "None", width: 1920, height: 1080, username: "alice", baseModel: "Krea 2",
    createdAt: "2026-11-28T22:00:00.000Z", url: `https://${HOTES.civitaiImages}/x/y/original=true/y.jpeg`, ...extra,
  });

  it("garde une image IA tout public en largeur, et la relit du disque", () => {
    const [f] = lireImagesIA({ items: [image()] });
    expect(f).toMatchObject({ id: "civitai-42", famille: "art IA", createur: "alice", date: "2026" });
    expect(f.image).toContain("/width=1920/");
    expect(lireFiche(f)).toEqual(f);
    expect(lireFiche({ ...f, image: "https://exemple.org/a.jpg" })).toBeNull();
  });

  it("écarte le contenu sensible, les images en hauteur, trop petites ou incomplètes", () => {
    const items = [image({ nsfw: true }), image({ nsfwLevel: "Soft" }), image({ width: 1080, height: 1920 }), image({ width: 800, height: 450 }), image({ width: null }), null];
    expect(lireImagesIA({ items })).toEqual([]);
  });

  it("garde les pages déjà lues quand une page échoue, et rend l'erreur", async () => {
    let n = 0;
    const r = await chargerArtIA([], async () =>
      n++ === 0 ? new Response(JSON.stringify({ items: [image()], metadata: { nextCursor: "a|b" } })) : new Response("", { status: 503 }),
    );
    expect(r.ajoutees).toHaveLength(1);
    expect(r.erreurs).toHaveLength(1);
  });

  it("plafonne à 3 images par auteur, catalogue existant compris", async () => {
    const items = [1, 2, 3, 4, 5].map((id) => image({ id }));
    const lire = async () => new Response(JSON.stringify({ items }));
    const r = await chargerArtIA([], lire);
    expect(r.ajoutees).toHaveLength(3);
    expect((await chargerArtIA(r.ajoutees, lire)).ajoutees).toHaveLength(0);
  });

  it("n'interroge jamais les peintures sans mouvement ni créateur (délai dépassé)", async () => {
    const urls: string[] = [];
    await rafraichirCatalogue({
      existant: [], pause: async () => undefined,
      axes: [{ type: "region", qid: "Q46", libelle: "Europe", origine: "hasard" }],
      fetcher: async (u) => (urls.push(decodeURIComponent(u)), new Response(JSON.stringify({ results: { bindings: [] } }))),
    });
    const peintures = urls.filter((u) => u.includes("wd:Q3305213"));
    expect(peintures.length).toBeGreaterThan(10);
    expect(peintures.every((u) => u.includes("?item wdt:P135 wd:Q"))).toBe(true);
  });

  it("commence par les mouvements absents du catalogue", async () => {
    const urls: string[] = [];
    await rafraichirCatalogue({
      existant: [{ ...FICHES_DEPART[0], mouvement: "impressionnisme" }], axes: [], pause: async () => undefined,
      fetcher: async (u) => {
        urls.push(u);
        throw new ErreurHttp(429, u);
      },
    });
    expect(urls[0]).not.toContain("Q40415");
  });

  it("crédits : réessaie après un 429, puis garde les lots déjà lus si Commons persiste", async () => {
    const page = { query: { pages: { "1": { title: "File:F0.jpg", imageinfo: [{ extmetadata: {} }] } } } };
    const attentes: number[] = [];
    const erreurs: unknown[] = [];
    let n = 0;
    const credits = await chargerCredits(
      Array.from({ length: 41 }, (_, i) => `F${i}.jpg`),
      async () => (++n === 2 ? new Response(JSON.stringify(page)) : new Response("", { status: 429 })),
      async (ms) => void attentes.push(ms),
      (err) => erreurs.push(err),
    );
    expect(credits.has("F0.jpg")).toBe(true);
    expect(erreurs).toHaveLength(1);
    expect(n).toBe(6); // 1 refus + 1 succès, puis 4 refus
    expect(attentes).toHaveLength(5);
  });

  it("un catalogue d'une version antérieure est à rafraîchir", () => {
    expect(lireCatalogue({ fiches: [], rafraichiLe: "2026-12-13T00:00:00Z" }).rafraichiLe).toBeNull();
    expect(lireCatalogue({ fiches: [], rafraichiLe: "2026-12-13T00:00:00Z", version: 2 }).rafraichiLe).not.toBeNull();
  });
});
