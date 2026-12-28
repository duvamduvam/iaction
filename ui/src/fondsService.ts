/*
 * T-237 — Fonds « merveilles » : l'état vivant (catalogue, notes, historique,
 * profil, fond de chaque conversation) et son cycle de vie.
 *
 * Une fabrique plutôt qu'un singleton figé : disque, réseau, hasard, horloge et
 * journal sont INJECTÉS (`DepsFonds`), ce qui permet de rejouer ici les critères
 * de la spec §8 (fond stable après réouverture, image en échec journalisée).
 * Le singleton de l'application, branché sur Tauri, vit dans fondsInstance.ts.
 *
 * ── Où est enregistré le fond d'une conversation ────────────────────────
 * Spec §3 : « champ `fond` du document de la conversation ». Les documents de
 * session de ChatPage et d'AgentPage sont déjà à leur plafond de cliquet et
 * portent chacun leur propre sérialisation ; y faire passer un champ de plus
 * aurait touché la persistance de deux fichiers dieux pour une donnée
 * décorative. Le fond est donc rangé à part, sous la clé d'état
 * `fonds-conversations` : { identifiant de conversation → QID }. L'effet est
 * celui de la spec (le fond appartient à la conversation, pas à l'horloge) ;
 * le stockage seul diffère.
 *
 * ── Ce qui n'est jamais muet ────────────────────────────────────────────
 * Écriture d'état, catalogue, image : chaque échec laisse une entrée au journal.
 */
import {
  ajouterMontre,
  axesDeRafraichissement,
  calculerProfil,
  lireHistorique,
  lireNotes,
  lireProfil,
  meilleuresEtPires,
  noterOeuvre,
  passageDu,
  tirerFond,
  type Fiche,
  type Montre,
  type Note,
  type Profil,
  type Rng,
  type Tirage,
} from "./fondsChoix";
import { chargerArtIA, fusionner, lireCatalogue, rafraichirCatalogue, VERSION_CATALOGUE, type CatalogueEtat, type Fetcher } from "./fondsCatalogue";
import { FICHES_DEPART } from "./fondsDepart";
import { lirePalette, variablesPourPalette, type Palette } from "./fondsPalette";
import { normaliserReglages, REGLAGES_DEFAUT, type ReglagesFonds } from "./fondsReglages";

export const ETAT_CATALOGUE = "fonds-catalogue";
export const ETAT_NOTES = "fonds-notes";
export const ETAT_HISTORIQUE = "fonds-historique";
export const ETAT_PROFIL = "fonds-profil";
export const ETAT_CONVERSATIONS = "fonds-conversations";
/** §9.2 : QID → palette de l'œuvre, calculée une seule fois. */
export const ETAT_PALETTES = "fonds-palettes";
/** Plafond de la table conversation → fond (les plus anciennes sortent d'abord). */
export const PLAFOND_CONVERSATIONS = 1000;

export interface JournalFonds {
  info: (msg: string, champs?: Record<string, string | number | boolean | null>) => void;
  warn: (msg: string, champs?: Record<string, string | number | boolean | null>) => void;
}

export interface DepsFonds {
  lire: (nom: string) => Promise<unknown>;
  ecrire: (nom: string, valeur: unknown) => Promise<void>;
  lireReglages: () => Promise<ReglagesFonds>;
  ecrireReglages: (r: ReglagesFonds) => Promise<void>;
  fetcher: Fetcher;
  rng: Rng;
  maintenant: () => Date;
  journal: JournalFonds;
  /** Charge l'image dans le cache du navigateur ; l'échec est rendu par le rappel. */
  prechargerImage: (url: string, enEchec: (raison: string) => void) => void;
  pause?: (ms: number) => Promise<void>;
  /** Palette d'une image (canvas) ; lève si elle ne peut pas être extraite (CORS, réseau). */
  extrairePalette: (urlImage: string) => Promise<Palette>;
  /** Pose les variables de thème sur `:root` ; `null` retire tout et rend le thème d'origine. */
  appliquerTheme: (variables: Record<string, string> | null) => void;
}

/** Instantané IMMUABLE (remplacé à chaque changement) : compatible `useSyncExternalStore`. */
export interface EtatFonds {
  pret: boolean;
  reglages: ReglagesFonds;
  /** Page (`chat`, `projects`) → conversation active, déclarée par la page. */
  convActives: Readonly<Record<string, string>>;
  /** Conversation → QID du fond. */
  fonds: Readonly<Record<string, string>>;
  catalogue: readonly Fiche[];
  notes: readonly Note[];
  /** QID dont l'image n'a pas chargé pendant cette session. */
  imagesEnEchec: readonly string[];
}

export interface ServiceFonds {
  demarrer: () => Promise<void>;
  abonner: (cb: () => void) => () => void;
  instantane: () => EtatFonds;
  declarerConversation: (page: string, id: string) => void;
  /** Donne (et mémorise) son fond à la conversation ; `null` si l'option est coupée ou le catalogue vide. */
  assurerFond: (convId: string) => Fiche | null;
  noter: (ficheId: string, etoiles: number) => void;
  signalerImageEnEchec: (ficheId: string, raison?: string) => void;
  definirReglages: (partiel: Partial<ReglagesFonds>) => Promise<void>;
  /** Recalcul du profil + rafraîchissement du catalogue, s'ils sont dus (≥ 7 jours). */
  passagePeriodique: () => Promise<void>;
  /** §9.2 : accorde (ou rend) les couleurs du thème à l'œuvre affichée (`null` : thème d'origine). */
  synchroniserTheme: (ficheId: string | null) => Promise<void>;
}

/** Fiche affichée pour une conversation, d'après un instantané. */
export function fondDe(etat: EtatFonds, convId: string | undefined): Fiche | null {
  if (!convId || !etat.reglages.actif) return null;
  const id = etat.fonds[convId];
  return id ? (etat.catalogue.find((f) => f.id === id) ?? null) : null;
}

/** Note actuelle d'une œuvre (1 à 5), ou `null` si elle n'est pas notée. */
export function noteDe(etat: EtatFonds, ficheId: string): number | null {
  return etat.notes.find((n) => n.id === ficheId)?.etoiles ?? null;
}

export function creerServiceFonds(deps: DepsFonds): ServiceFonds {
  let etat: EtatFonds = {
    pret: false,
    reglages: REGLAGES_DEFAUT,
    convActives: {},
    fonds: {},
    catalogue: FICHES_DEPART,
    notes: [],
    imagesEnEchec: [],
  };
  let historique: Montre[] = [];
  let profil: Profil = { scores: {}, calculeLe: null };
  let rafraichiLe: string | null = null;
  /** Fond tiré d'avance pour la PROCHAINE conversation (et préchargé), pas encore compté dans l'historique. */
  let reserve: Tirage | null = null;
  let demarrage: Promise<void> | null = null;
  let palettes: Record<string, Palette> = {};
  const paletteEnEchec = new Set<string>();
  let jetonTheme = 0;
  let passageEnCours = false;
  const abonnes = new Set<() => void>();
  const chaines = new Map<string, Promise<void>>();

  const poser = (patch: Partial<EtatFonds>) => {
    etat = { ...etat, ...patch };
    for (const cb of [...abonnes]) cb();
  };

  /** Écritures d'un même état mises en file : jamais deux `state_write` concurrents sur la même clé. */
  const persister = (nom: string, valeur: unknown) => {
    const suite = (chaines.get(nom) ?? Promise.resolve()).then(() =>
      deps.ecrire(nom, valeur).catch((err: unknown) => {
        deps.journal.warn("fonds : état non enregistré", { etat: nom, erreur: String(err) });
      }),
    );
    chaines.set(nom, suite);
  };

  const persisterCatalogue = () => {
    const doc: CatalogueEtat = { fiches: [...etat.catalogue], rafraichiLe, version: VERSION_CATALOGUE };
    persister(ETAT_CATALOGUE, doc);
  };

  function tirer(): Tirage | null {
    return tirerFond({
      catalogue: etat.catalogue,
      historique,
      notes: etat.notes,
      profil,
      part: etat.reglages.decouverte,
      sources: etat.reglages.sources,
      rng: deps.rng,
      maintenant: deps.maintenant(),
    });
  }

  /** Tire et précharge le fond de la conversation d'après. */
  function preparerReserve() {
    reserve = etat.reglages.actif ? tirer() : null;
    if (!reserve) return;
    const id = reserve.fiche.id;
    deps.prechargerImage(reserve.fiche.image, (raison) => {
      deps.journal.warn("fonds : image de la prochaine conversation non préchargée", { id, raison });
    });
  }

  async function charger() {
    const [cat, notes, hist, prof, conv, reglages, pal] = await Promise.all([
      deps.lire(ETAT_CATALOGUE),
      deps.lire(ETAT_NOTES),
      deps.lire(ETAT_HISTORIQUE),
      deps.lire(ETAT_PROFIL),
      deps.lire(ETAT_CONVERSATIONS),
      deps.lireReglages(),
      deps.lire(ETAT_PALETTES),
    ]);
    const brutPal = typeof pal === "object" && pal !== null ? (pal as { palettes?: unknown }).palettes : undefined;
    palettes = {};
    if (typeof brutPal === "object" && brutPal !== null) {
      for (const [id, p] of Object.entries(brutPal)) {
        const ok = lirePalette(p);
        if (ok) palettes[id] = ok;
      }
    }
    const catalogue = lireCatalogue(cat);
    rafraichiLe = catalogue.rafraichiLe;
    historique = lireHistorique(hist);
    profil = lireProfil(prof);
    const fonds: Record<string, string> = {};
    const brut = typeof conv === "object" && conv !== null ? (conv as { fonds?: unknown }).fonds : undefined;
    if (typeof brut === "object" && brut !== null) {
      for (const [c, id] of Object.entries(brut)) if (typeof id === "string") fonds[c] = id;
    }
    poser({
      pret: true,
      reglages: normaliserReglages(reglages),
      fonds,
      catalogue: catalogue.fiches.length > 0 ? catalogue.fiches : FICHES_DEPART,
      notes: lireNotes(notes),
    });
  }

  async function passagePeriodique() {
    if (passageEnCours || !etat.pret || !etat.reglages.actif) return;
    const maintenant = deps.maintenant();
    if (!passageDu(profil.calculeLe, maintenant) && !passageDu(rafraichiLe, maintenant)) return;
    passageEnCours = true;
    try {
      // 1. Profil : local, sans coût.
      profil = calculerProfil(etat.notes, etat.catalogue, maintenant);
      persister(ETAT_PROFIL, profil);
      const { meilleures, pires } = meilleuresEtPires(profil, 5);

      // 2. Catalogue : proches des mieux notés, hasard dans les zones jamais montrées.
      const axes = axesDeRafraichissement(etat.catalogue, profil, historique, deps.rng);
      // L'art IA d'abord : quelques secondes, contre une minute ou plus pour Wikidata.
      const ia = etat.reglages.sources.ia ? await chargerArtIA(etat.catalogue, deps.fetcher) : { ajoutees: [], erreurs: [], requetes: 0 };
      if (ia.ajoutees.length > 0) poser({ catalogue: fusionner(etat.catalogue, ia.ajoutees) });
      const wiki = await rafraichirCatalogue({ existant: etat.catalogue, axes, fetcher: deps.fetcher, pause: deps.pause });
      const res = {
        ajoutees: [...ia.ajoutees, ...wiki.ajoutees],
        erreurs: [...ia.erreurs, ...wiki.erreurs],
        requetes: ia.requetes + wiki.requetes,
      };
      if (res.ajoutees.length > 0) poser({ catalogue: fusionner(etat.catalogue, res.ajoutees) });
      if (res.erreurs.length === 0) rafraichiLe = maintenant.toISOString();
      if (res.ajoutees.length > 0 || res.erreurs.length === 0) persisterCatalogue();
      reserve = null;

      deps.journal.info("fonds : passage hebdomadaire", {
        notes: etat.notes.length,
        meilleures: meilleures.join(" ; "),
        pires: pires.join(" ; "),
        axes: axes.map((a) => `${a.origine}:${a.type}:${a.libelle}`).join(" ; "),
        ajoutees: res.ajoutees.length,
        ajouteesIA: ia.ajoutees.length,
        requetes: res.requetes,
        catalogue: etat.catalogue.length,
      });
      if (res.erreurs.length > 0) {
        deps.journal.warn("fonds : rafraîchissement du catalogue incomplet, dernier catalogue connu conservé", {
          erreurs: res.erreurs.join(" | ").slice(0, 400),
        });
      }
    } catch (err) {
      deps.journal.warn("fonds : passage hebdomadaire interrompu", { erreur: String(err) });
    } finally {
      passageEnCours = false;
    }
  }

  return {
    demarrer() {
      demarrage ??= charger()
        .then(() => passagePeriodique())
        .catch((err: unknown) => {
          // Lecture d'état ou de config impossible : l'option reste coupée, et on le DIT.
          deps.journal.warn("fonds : démarrage impossible, fond normal conservé", { erreur: String(err) });
          poser({ pret: true });
        });
      return demarrage;
    },

    abonner(cb) {
      abonnes.add(cb);
      return () => abonnes.delete(cb);
    },

    instantane: () => etat,

    declarerConversation(page, id) {
      if (!id || etat.convActives[page] === id) return;
      poser({ convActives: { ...etat.convActives, [page]: id } });
    },

    assurerFond(convId) {
      if (!etat.pret || !etat.reglages.actif || !convId) return null;
      const connu = fondDe(etat, convId);
      if (connu) return connu;

      const tirage = reserve ?? tirer();
      reserve = null;
      if (!tirage) {
        deps.journal.warn("fonds : aucune œuvre admissible pour la conversation", { catalogue: etat.catalogue.length });
        return null;
      }
      historique = ajouterMontre(historique, { id: tirage.fiche.id, date: deps.maintenant().toISOString(), mode: tirage.mode });
      persister(ETAT_HISTORIQUE, { montres: historique });

      const fonds = { ...etat.fonds, [convId]: tirage.fiche.id };
      const cles = Object.keys(fonds);
      for (const c of cles.slice(0, Math.max(0, cles.length - PLAFOND_CONVERSATIONS))) delete fonds[c];
      persister(ETAT_CONVERSATIONS, { fonds });
      poser({ fonds });
      preparerReserve();
      return tirage.fiche;
    },

    noter(ficheId, etoiles) {
      const notes = noterOeuvre(etat.notes, ficheId, etoiles, deps.maintenant());
      persister(ETAT_NOTES, { notes });
      poser({ notes });
    },

    signalerImageEnEchec(ficheId, raison = "chargement impossible") {
      if (etat.imagesEnEchec.includes(ficheId)) return;
      const fiche = etat.catalogue.find((f) => f.id === ficheId);
      deps.journal.warn("fonds : image non chargée, fond normal rétabli", {
        id: ficheId,
        fichier: fiche ? (fiche.image.split("/").pop() ?? "").slice(0, 120) : null,
        raison,
      });
      poser({ imagesEnEchec: [...etat.imagesEnEchec, ficheId] });
    },

    async definirReglages(partiel) {
      const avant = etat.reglages;
      const apres = normaliserReglages({ ...avant, ...partiel });
      poser({ reglages: apres });
      reserve = null;
      try {
        await deps.ecrireReglages(apres);
      } catch (err) {
        poser({ reglages: avant });
        deps.journal.warn("fonds : réglage non enregistré", { erreur: String(err) });
        throw err;
      }
      if (apres.actif && !avant.actif) await passagePeriodique();
    },

    passagePeriodique,

    async synchroniserTheme(ficheId) {
      const mien = ++jetonTheme;
      const r = etat.reglages;
      if (!r.actif || !r.couleurs || !ficheId || etat.imagesEnEchec.includes(ficheId) || paletteEnEchec.has(ficheId)) {
        deps.appliquerTheme(null);
        return;
      }
      let palette = palettes[ficheId];
      if (!palette) {
        const fiche = etat.catalogue.find((f) => f.id === ficheId);
        if (!fiche) {
          deps.appliquerTheme(null);
          return;
        }
        try {
          palette = await deps.extrairePalette(fiche.image);
        } catch (err) {
          paletteEnEchec.add(ficheId);
          deps.journal.warn("fonds : palette non extraite, thème d'origine conservé", { id: ficheId, erreur: String(err).slice(0, 200) });
          if (mien === jetonTheme) deps.appliquerTheme(null);
          return;
        }
        palettes = { ...palettes, [ficheId]: palette };
        const cles = Object.keys(palettes);
        for (const c of cles.slice(0, Math.max(0, cles.length - PLAFOND_CONVERSATIONS))) delete palettes[c];
        persister(ETAT_PALETTES, { palettes });
      }
      // Une conversation plus récente a été demandée pendant l'extraction : on ne l'écrase pas.
      if (mien === jetonTheme) deps.appliquerTheme(variablesPourPalette(palette));
    },
  };
}
