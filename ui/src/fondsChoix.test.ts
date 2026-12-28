/*
 * T-237 — critères 1 à 4 de docs/spec-fonds-merveilles.md §8 : la part de
 * découverte est un plancher, aucune étiquette n'est exclue, la non-répétition
 * tient, deux fonds consécutifs diffèrent. Hasard injecté (graine fixe).
 */
import { describe, expect, it } from "vitest";
import { HOTES } from "./fondsCatalogue";
import {
  admissibles,
  ajouterMontre,
  axesDeRafraichissement,
  calculerProfil,
  meilleuresEtPires,
  noterOeuvre,
  passageDu,
  probabilitesExploitation,
  sourceDe,
  tirerFond,
  PLAFOND_HISTORIQUE,
  type Fiche,
  type Montre,
  type Note,
  type Profil,
  type Rng,
} from "./fondsChoix";

/** mulberry32 : petit générateur à graine, reproductible. */
function rngGraine(graine: number): Rng {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Catalogue synthétique : toutes les combinaisons famille × région existent. */
function catalogue(n: number): Fiche[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `Q${i + 1}`,
    titre: `Œuvre ${i + 1}`,
    image: `https://${HOTES.commons}/wiki/Special:FilePath/x.jpg?width=1920`,
    credit: "A",
    licence: "CC0",
    lien: `https://${HOTES.wikidata}/wiki/Q1`,
    famille: `f${i % 5}`,
    region: `r${Math.floor(i / 5) % 6}`,
    epoque: `e${i % 8}`,
    createur: `c${i % 50}`,
  }));
}

const VIDE: Profil = { scores: {}, calculeLe: null };
const T0 = new Date("2026-12-06T10:00:00Z");

/** Rejoue `n` conversations ; `noteDe` décide de la note posée sur chaque fond (ou `null`). */
function simuler(
  cat: Fiche[],
  n: number,
  part: number,
  rng: Rng,
  noteDe: (mode: string, i: number) => number | null,
) {
  let historique: Montre[] = [];
  let notes: Note[] = [];
  let profil = VIDE;
  const tirages: { id: string; mode: string }[] = [];
  for (let i = 0; i < n; i++) {
    const maintenant = new Date(T0.getTime() + i * 60_000);
    const t = tirerFond({ catalogue: cat, historique, notes, profil, part, rng, maintenant });
    if (!t) throw new Error(`catalogue épuisé au tirage ${i}`);
    historique = ajouterMontre(historique, { id: t.fiche.id, date: maintenant.toISOString(), mode: t.mode });
    tirages.push({ id: t.fiche.id, mode: t.mode });
    const e = noteDe(t.mode, i);
    if (e !== null) notes = noterOeuvre(notes, t.fiche.id, e, maintenant);
    if (i % 25 === 24) profil = calculerProfil(notes, cat, maintenant); // recalcul « hebdomadaire » accéléré
  }
  return tirages;
}

describe("critère 1 — la part de découverte est un plancher", () => {
  it("vaut p à ±3 points sur 1 000 tirages, même si toutes les découvertes sont notées 1 étoile", () => {
    const tirages = simuler(catalogue(2000), 1000, 0.35, rngGraine(2026), (mode) => (mode === "decouverte" ? 1 : 5));
    const part = tirages.filter((t) => t.mode === "decouverte").length / tirages.length;
    expect(Math.abs(part - 0.35)).toBeLessThanOrEqual(0.03);
  });

  it("suit aussi les bornes du réglage (20 % et 60 %)", () => {
    for (const p of [0.2, 0.6]) {
      const tirages = simuler(catalogue(2000), 1000, p, rngGraine(7), (mode) => (mode === "decouverte" ? 1 : 3));
      const part = tirages.filter((t) => t.mode === "decouverte").length / tirages.length;
      expect(Math.abs(part - p)).toBeLessThanOrEqual(0.03);
    }
  });
});

describe("critère 2 — aucune étiquette n'est exclue", () => {
  it("une étiquette dont toutes les notes valent 1 étoile garde une probabilité non nulle", () => {
    const cat = catalogue(100);
    const mauvaises = cat.filter((f) => f.famille === "f0").slice(0, 10);
    const notes: Note[] = mauvaises.reduce<Note[]>((acc, f) => noterOeuvre(acc, f.id, 1, T0), []);
    const profil = calculerProfil(notes, cat, T0);
    expect(profil.scores["famille:f0"]).toBeLessThan(0);

    // Œuvres non notées de la même étiquette : encore tirables.
    const candidates = admissibles(cat, [], notes, T0);
    const f0 = candidates.filter((f) => f.famille === "f0");
    expect(f0.length).toBeGreaterThan(0);
    const probas = probabilitesExploitation(candidates, profil);
    const p = (f: Fiche) => probas[candidates.indexOf(f)];
    const autre = candidates.find((f) => f.famille === "f1" && f.region === f0[0].region) ?? candidates.find((f) => f.famille === "f1");
    expect(p(f0[0])).toBeGreaterThan(0);
    expect(p(f0[0])).toBeLessThan(p(autre as Fiche)); // baisse, sans zéro

    // Et elle sort réellement en exploitation pure.
    const rng = rngGraine(11);
    const sorties = Array.from({ length: 2000 }, () =>
      tirerFond({ catalogue: cat, historique: [], notes, profil, part: 0, rng, maintenant: T0 }),
    ).filter((t) => t?.fiche.famille === "f0");
    expect(sorties.length).toBeGreaterThan(0);
    for (const t of sorties) expect(mauvaises.map((m) => m.id)).not.toContain(t?.fiche.id); // l'ŒUVRE notée 1 reste exclue
  });
});

describe("critère 3 — non-répétition", () => {
  it("une œuvre montrée ne revient pas dans la fenêtre de 200 ; une œuvre notée 1 étoile ne revient jamais", () => {
    const cat = catalogue(600);
    const tirages = simuler(cat, 500, 0.35, rngGraine(3), (mode) => (mode === "decouverte" ? 1 : null));
    const dernier = new Map<string, number>();
    const uneEtoile = new Set(tirages.filter((t) => t.mode === "decouverte").map((t) => t.id));
    tirages.forEach((t, i) => {
      const avant = dernier.get(t.id);
      if (avant !== undefined) {
        expect(i - avant).toBeGreaterThan(200);
        expect(uneEtoile.has(t.id)).toBe(false);
      }
      dernier.set(t.id, i);
    });
  });

  it("une œuvre notée 5 étoiles peut revenir après 60 jours, pas avant", () => {
    const cat = catalogue(3);
    const montre: Montre = { id: "Q1", date: T0.toISOString(), mode: "exploitation" };
    const notes = noterOeuvre([], "Q1", 5, T0);
    const jours = (j: number) => new Date(T0.getTime() + j * 86_400_000);
    expect(admissibles(cat, [montre], notes, jours(59)).map((f) => f.id)).not.toContain("Q1");
    expect(admissibles(cat, [montre], notes, jours(60)).map((f) => f.id)).toContain("Q1");
    // Sans le 5 étoiles, la fenêtre tient quel que soit le temps écoulé.
    expect(admissibles(cat, [montre], [], jours(400)).map((f) => f.id)).not.toContain("Q1");
  });
});

describe("critère 4 — diversité immédiate", () => {
  it("deux fonds consécutifs n'ont jamais la même famille ni la même région", () => {
    const cat = catalogue(1500);
    const parId = new Map(cat.map((f) => [f.id, f]));
    const tirages = simuler(cat, 400, 0.35, rngGraine(42), () => null);
    for (let i = 1; i < tirages.length; i++) {
      const a = parId.get(tirages[i - 1].id) as Fiche;
      const b = parId.get(tirages[i].id) as Fiche;
      expect(b.famille).not.toBe(a.famille);
      expect(b.region).not.toBe(a.region);
    }
  });

  it("assouplit la contrainte plutôt que de ne rien montrer quand le catalogue ne la permet pas", () => {
    const cat = catalogue(1).map((f) => ({ ...f }));
    const h: Montre[] = [{ id: "Q1", date: T0.toISOString(), mode: "exploitation" }];
    const t = tirerFond({ catalogue: cat, historique: h, notes: [], profil: VIDE, part: 0.35, rng: rngGraine(1), maintenant: T0 });
    expect(t?.fiche.id).toBe("Q1"); // catalogue épuisé : reprise de la moins récente
  });
});

describe("profil et rythme", () => {
  it("score = Σ(étoiles−3)/(n+3), tiré vers zéro quand les notes sont rares", () => {
    const cat = catalogue(10);
    const une = calculerProfil(noterOeuvre([], "Q1", 5, T0), cat, T0);
    expect(une.scores["famille:f0"]).toBeCloseTo(2 / 4);
    const deux = calculerProfil(noterOeuvre(noterOeuvre([], "Q1", 5, T0), "Q6", 5, T0), cat, T0);
    expect(deux.scores["famille:f0"]).toBeCloseTo(4 / 5);
  });

  it("une note modifiée remplace la précédente", () => {
    const n = noterOeuvre(noterOeuvre([], "Q1", 2, T0), "Q1", 4, T0);
    expect(n).toHaveLength(1);
    expect(n[0].etoiles).toBe(4);
  });

  it("l'historique est plafonné à 500 entrées", () => {
    let h: Montre[] = [];
    for (let i = 0; i < PLAFOND_HISTORIQUE + 20; i++) h = ajouterMontre(h, { id: `Q${i}`, date: T0.toISOString(), mode: "exploitation" });
    expect(h).toHaveLength(PLAFOND_HISTORIQUE);
    expect(h[h.length - 1].id).toBe(`Q${PLAFOND_HISTORIQUE + 19}`);
  });

  it("le passage est dû au-delà de 7 jours, ou s'il n'a jamais eu lieu", () => {
    expect(passageDu(null, T0)).toBe(true);
    expect(passageDu(new Date(T0.getTime() - 6 * 86_400_000).toISOString(), T0)).toBe(false);
    expect(passageDu(new Date(T0.getTime() - 8 * 86_400_000).toISOString(), T0)).toBe(true);
  });

  it("le bilan sort les meilleures et les pires étiquettes", () => {
    const b = meilleuresEtPires({ scores: { "a:1": 0.5, "a:2": -0.5, "a:3": 0 }, calculeLe: null }, 5);
    expect(b.meilleures[0]).toContain("a:1");
    expect(b.pires[0]).toContain("a:2");
  });

  it("les axes du rafraîchissement : moitié proches des mieux notés, moitié au hasard dans une zone peu vue", () => {
    const cat = catalogue(10).map((f) => ({ ...f, mouvement: "baroque", refs: { mouvement: "Q37853" } }));
    const profil: Profil = { scores: { "mouvement:baroque": 0.8 }, calculeLe: null };
    const axes = axesDeRafraichissement(cat, profil, [], rngGraine(5), 6);
    expect(axes.filter((a) => a.origine === "proche").map((a) => a.qid)).toEqual(["Q37853"]);
    const hasard = axes.filter((a) => a.origine === "hasard");
    expect(hasard.length).toBeGreaterThan(0);
    expect(hasard.every((a) => a.type === "region")).toBe(true);
  });
});

describe("part des sources (T-252)", () => {
  const cat = [
    ...catalogue(900).map((f) => ({ ...f, famille: "site naturel" })),
    ...catalogue(60).map((f, i) => ({ ...f, id: `P${i}`, famille: "peinture" })),
    ...catalogue(60).map((f, i) => ({ ...f, id: `I${i}`, famille: "art IA" })),
  ];
  const compter = (sources?: { art: boolean; ia: boolean; lieux: boolean }) => {
    const rng = rngGraine(8);
    const n = { art: 0, ia: 0, lieux: 0 };
    for (let i = 0; i < 2000; i++) {
      const t = tirerFond({ catalogue: cat, historique: [], notes: [], profil: VIDE, part: 0.35, sources, rng, maintenant: T0 });
      if (t) n[sourceDe(t.fiche)]++;
    }
    return n;
  };

  it("ne dépend pas du nombre de fiches : 60 % art, 30 % IA, 10 % lieux", () => {
    const n = compter();
    expect(Math.abs(n.art / 2000 - 0.6)).toBeLessThan(0.04);
    expect(Math.abs(n.ia / 2000 - 0.3)).toBeLessThan(0.04);
    expect(Math.abs(n.lieux / 2000 - 0.1)).toBeLessThan(0.04);
  });

  it("une source coupée ne sort jamais", () => {
    expect(compter({ art: true, ia: true, lieux: false }).lieux).toBe(0);
  });
});
