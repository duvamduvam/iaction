/*
 * T-237 — critères 5, 6 et 7 (spec §8) : fond stable par conversation, image en
 * échec journalisée, cartouche toujours crédité. Disque, réseau et journal sont
 * des doublures en mémoire.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FondCartouche } from "./FondCartouche";
import { CREDIT_ABSENT, LICENCE_ABSENTE } from "./fondsCatalogue";
import { FICHES_DEPART } from "./fondsDepart";
import { creerServiceFonds, fondDe, noteDe, type DepsFonds } from "./fondsService";
import { REGLAGES_DEFAUT } from "./fondsReglages";

function rngGraine(graine: number) {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** « Disque » partagé entre deux instances : simule un redémarrage de l'application. */
function creerBanc(reglagesInitiaux = { ...REGLAGES_DEFAUT, actif: true }) {
  const disque = new Map<string, unknown>();
  let reglages = reglagesInitiaux;
  const journal = { info: vi.fn(), warn: vi.fn() };
  const themes: (Record<string, string> | null)[] = [];
  const deps = (): DepsFonds => ({
    lire: async (nom) => disque.get(nom) ?? {},
    ecrire: async (nom, v) => void disque.set(nom, JSON.parse(JSON.stringify(v))),
    lireReglages: async () => reglages,
    ecrireReglages: async (r) => void (reglages = r),
    // Réseau coupé : le dernier catalogue connu doit suffire.
    fetcher: async () => {
      throw new TypeError("Failed to fetch");
    },
    rng: rngGraine(99),
    maintenant: () => new Date("2026-12-06T10:00:00Z"),
    journal,
    prechargerImage: () => undefined,
    pause: async () => undefined,
    extrairePalette: async () => [{ hex: "#cc2222", poids: 1 }],
    appliquerTheme: (v) => void themes.push(v),
  });
  const vider = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  return { disque, journal, deps, vider, themes };
}

describe("critère 5 — le fond d'une conversation est stable", () => {
  it("rouvrir l'onglet, puis relancer l'application, remet la même œuvre", async () => {
    const banc = creerBanc();
    const a = creerServiceFonds(banc.deps());
    await a.demarrer();
    const premier = a.assurerFond("conv-1");
    expect(premier).not.toBeNull();
    const autre = a.assurerFond("conv-2");
    expect(autre?.id).not.toBe(premier?.id); // à chaque conversation, un nouveau fond
    expect(a.assurerFond("conv-1")?.id).toBe(premier?.id); // « rouvrir l'onglet »
    await banc.vider();

    const b = creerServiceFonds(banc.deps()); // « redémarrage »
    await b.demarrer();
    expect(fondDe(b.instantane(), "conv-1")?.id).toBe(premier?.id);
    expect(b.assurerFond("conv-1")?.id).toBe(premier?.id);
  });

  it("l'option coupée : aucun fond, aucun tirage, aucun accès réseau", async () => {
    const banc = creerBanc({ ...REGLAGES_DEFAUT, actif: false });
    const fetcher = vi.fn();
    const s = creerServiceFonds({ ...banc.deps(), fetcher });
    await s.demarrer();
    expect(s.assurerFond("conv-1")).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("hors ligne : le catalogue embarqué suffit, l'échec du rafraîchissement est journalisé", async () => {
    const banc = creerBanc();
    const s = creerServiceFonds(banc.deps());
    await s.demarrer();
    expect(s.instantane().catalogue.length).toBe(FICHES_DEPART.length);
    expect(s.assurerFond("conv-1")).not.toBeNull();
    expect(banc.journal.warn).toHaveBeenCalledWith(expect.stringContaining("catalogue incomplet"), expect.anything());
  });

  it("la note se garde sur disque et se change d'un nouveau clic", async () => {
    const banc = creerBanc();
    const s = creerServiceFonds(banc.deps());
    await s.demarrer();
    const f = s.assurerFond("conv-1");
    s.noter(f?.id as string, 2);
    s.noter(f?.id as string, 5);
    expect(noteDe(s.instantane(), f?.id as string)).toBe(5);
    await banc.vider();
    expect(banc.disque.get("fonds-notes")).toEqual({ notes: [expect.objectContaining({ id: f?.id, etoiles: 5 })] });
  });
});

describe("critère 6 — une image qui ne charge pas", () => {
  it("laisse une entrée au journal et marque l'image en échec (une seule fois)", async () => {
    const banc = creerBanc();
    const s = creerServiceFonds(banc.deps());
    await s.demarrer();
    const f = s.assurerFond("conv-1");
    banc.journal.warn.mockClear();
    s.signalerImageEnEchec(f?.id as string, "chargement impossible");
    s.signalerImageEnEchec(f?.id as string);
    expect(banc.journal.warn).toHaveBeenCalledTimes(1);
    expect(banc.journal.warn).toHaveBeenCalledWith(expect.stringContaining("image non chargée"), expect.objectContaining({ id: f?.id }));
    expect(s.instantane().imagesEnEchec).toContain(f?.id);
  });
});

describe("critère 7 — le cartouche affiche toujours crédit et licence", () => {
  it("pour toute fiche du catalogue de départ", () => {
    for (const f of FICHES_DEPART) {
      const html = renderToStaticMarkup(<FondCartouche fiche={f} note={null} onNoter={() => undefined} />);
      expect(f.credit.trim()).not.toBe("");
      expect(f.licence.trim()).not.toBe("");
      // Le HTML échappe `&`, `'` et `"` : on compare au texte échappé.
      const echappe = (t: string) => renderToStaticMarkup(<span>{t}</span>).replace(/<\/?span>/g, "");
      expect(html).toContain(echappe(f.credit));
      expect(html).toContain(echappe(f.licence));
      expect(html).toContain("Voir la fiche");
      expect(html.match(/<button/g)).toHaveLength(5);
    }
  });

  it("même sans information de Commons, et avec cinq étoiles", () => {
    const f = { ...FICHES_DEPART[0], credit: CREDIT_ABSENT, licence: LICENCE_ABSENTE };
    const html = renderToStaticMarkup(<FondCartouche fiche={f} note={3} onNoter={() => undefined} imageEnEchec />);
    expect(html).toContain(CREDIT_ABSENT);
    expect(html).toContain(LICENCE_ABSENTE);
    expect(html.match(/<button/g)).toHaveLength(5);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toContain("Image indisponible");
  });
});

describe("critère 10 — couleurs accordées : retrait exact", () => {
  it("accorde le thème à l'œuvre, puis le retire en décochant la case ou en coupant les fonds", async () => {
    const banc = creerBanc();
    const s = creerServiceFonds(banc.deps());
    await s.demarrer();
    const f = s.assurerFond("conv-1");
    await s.synchroniserTheme(f?.id as string);
    const posee = banc.themes[banc.themes.length - 1];
    expect(posee).not.toBeNull();
    expect(Object.keys(posee as object).some((k) => k.startsWith("--status-"))).toBe(false);

    await s.definirReglages({ couleurs: false });
    await s.synchroniserTheme(f?.id as string);
    expect(banc.themes[banc.themes.length - 1]).toBeNull();

    await s.definirReglages({ couleurs: true });
    await s.synchroniserTheme(f?.id as string);
    expect(banc.themes[banc.themes.length - 1]).not.toBeNull();
    await s.definirReglages({ actif: false });
    await s.synchroniserTheme(f?.id as string);
    expect(banc.themes[banc.themes.length - 1]).toBeNull();
  });

  it("la palette est calculée une seule fois par œuvre, puis relue du disque", async () => {
    const banc = creerBanc();
    const extraire = vi.fn(async () => [{ hex: "#2244cc", poids: 1 }]);
    const s = creerServiceFonds({ ...banc.deps(), extrairePalette: extraire });
    await s.demarrer();
    const f = s.assurerFond("conv-1");
    await s.synchroniserTheme(f?.id as string);
    await s.synchroniserTheme(f?.id as string);
    expect(extraire).toHaveBeenCalledTimes(1);
    await banc.vider();
    const b = creerServiceFonds({ ...banc.deps(), extrairePalette: extraire });
    await b.demarrer();
    await b.synchroniserTheme(f?.id as string);
    expect(extraire).toHaveBeenCalledTimes(1);
  });

  it("canvas contaminé (pas de CORS) : thème d'origine, une ligne au journal, pas de nouvel essai", async () => {
    const banc = creerBanc();
    const extraire = vi.fn(async () => {
      throw new Error("canvas contaminé");
    });
    const s = creerServiceFonds({ ...banc.deps(), extrairePalette: extraire });
    await s.demarrer();
    const f = s.assurerFond("conv-1");
    banc.journal.warn.mockClear();
    await s.synchroniserTheme(f?.id as string);
    await s.synchroniserTheme(f?.id as string);
    expect(banc.themes[banc.themes.length - 1]).toBeNull();
    expect(extraire).toHaveBeenCalledTimes(1);
    expect(banc.journal.warn).toHaveBeenCalledWith(expect.stringContaining("palette non extraite"), expect.objectContaining({ id: f?.id }));
  });
});
