/*
 * T-237 — Fonds « merveilles » : la décision, sans réseau ni DOM.
 *
 * Tout ce qui choisit un fond tient ici : profil de goût par étiquettes, tirage
 * découverte / exploitation, contraintes de répétition et de diversité,
 * axes du rafraîchissement hebdomadaire. Le hasard et l'horloge sont INJECTÉS
 * (`Rng`, `maintenant`) : c'est ce qui rend les critères de la spec
 * (docs/spec-fonds-merveilles.md §8) mesurables sur 1 000 tirages.
 *
 * ── Ce que ce fichier garantit (et que les tests verrouillent) ──────────
 * 1. La part de découverte est un PLANCHER : le mode se tire d'abord, avant
 *    toute lecture de note, avec la probabilité réglée. Aucune note, aucun
 *    profil n'y entre jamais (§5.3).
 * 2. Aucune étiquette n'est exclue : un mauvais score baisse une probabilité
 *    (softmax), il ne la met jamais à zéro. Seule l'ŒUVRE notée 1 étoile ne
 *    revient plus (§5.2).
 * 3. La notoriété (sitelinks) n'est pas ici : elle sert de seuil d'entrée au
 *    catalogue, jamais de poids au tirage (§4).
 */

/** Alea injecté : renvoie un réel dans [0, 1). */
export type Rng = () => number;

export type Mode = "decouverte" | "exploitation";

/** Références Wikidata (QID) des étiquettes — servent seulement à viser les requêtes du rafraîchissement. */
export interface RefsFiche {
  mouvement?: string;
  createur?: string;
  region?: string;
}

export interface Fiche {
  /** QID Wikidata. */
  id: string;
  titre: string;
  createur?: string;
  date?: string;
  lieu?: string;
  /** URL d'image en vignette (`Special:FilePath/…?width=1920`). */
  image: string;
  /** Crédit et licence de la photo (Commons) — jamais vides : voir `creditAffiche`. */
  credit: string;
  licence: string;
  /** Lien de la fiche : Wikipédia FR, sinon EN, sinon Wikidata. */
  lien: string;
  famille: string;
  epoque: string;
  region: string;
  mouvement?: string;
  refs?: RefsFiche;
}

export interface Note {
  id: string;
  etoiles: number;
  date: string;
}

export interface Montre {
  id: string;
  date: string;
  mode: Mode;
}

export interface Profil {
  scores: Record<string, number>;
  /** Date du dernier recalcul (ISO), `null` tant qu'il n'a jamais eu lieu. */
  calculeLe: string | null;
}

export const NOTE_NEUTRE = 3;
/** Lissage du profil : tire le score vers zéro tant qu'il y a peu de notes. */
export const K_LISSAGE = 3;
export const TEMPERATURE = 0.5;
export const FENETRE_NON_REPETITION = 200;
export const JOURS_RETOUR_CINQ_ETOILES = 60;
export const PLAFOND_HISTORIQUE = 500;
export const JOURS_ENTRE_PASSAGES = 7;

export const PART_DECOUVERTE = { defaut: 0.35, min: 0.2, max: 0.6 } as const;
export const VOILE = { defaut: 0.78, min: 0.6, max: 0.9 } as const;

/* ───────────── Sources (T-252) ───────────── */

/** Ce que l'utilisateur active ou coupe : œuvres d'art, art généré par IA, lieux du patrimoine mondial. */
export type Source = "art" | "ia" | "lieux";
export type SourcesActives = Record<Source, boolean>;

export const FAMILLE_IA = "art IA";
export const SOURCES_DEFAUT: SourcesActives = { art: true, ia: true, lieux: true };
/**
 * Part de chaque source, tirée AVANT l'œuvre : sans elle, le nombre de fiches
 * décide (471 lieux contre 38 œuvres d'art : des parcs tous les jours).
 * Renormalisée sur les sources actives qui ont encore quelque chose à montrer.
 */
export const PARTS_SOURCES: Record<Source, number> = { art: 0.6, ia: 0.3, lieux: 0.1 };

export function sourceDe(f: Pick<Fiche, "famille">): Source {
  if (f.famille === FAMILLE_IA) return "ia";
  return f.famille === "peinture" || f.famille === "sculpture" ? "art" : "lieux";
}

const JOUR_MS = 86_400_000;
/** Valeur d'étiquette qui ne dit rien : jamais comptée, jamais comparée. */
const INCONNU = "inconnue";

/** Borne `x` dans [min, max] ; une valeur non numérique donne `defaut`. */
export function borner(x: unknown, min: number, max: number, defaut: number): number {
  if (typeof x !== "number" || !Number.isFinite(x)) return defaut;
  return Math.min(max, Math.max(min, x));
}

function valeurConnue(v: string | undefined): v is string {
  return typeof v === "string" && v !== "" && v !== INCONNU;
}

/** Étiquettes d'une fiche (`type:valeur`) — les valeurs inconnues sont omises. */
export function etiquettes(f: Fiche): string[] {
  const out: string[] = [];
  const poser = (type: string, v: string | undefined) => {
    if (valeurConnue(v)) out.push(`${type}:${v}`);
  };
  poser("famille", f.famille);
  poser("epoque", f.epoque);
  poser("region", f.region);
  poser("mouvement", f.mouvement);
  poser("createur", f.createur);
  return out;
}

/* ───────────── Notes et historique ───────────── */

/** Pose une note ; une note modifiée REMPLACE la précédente (§6). */
export function noterOeuvre(notes: readonly Note[], id: string, etoiles: number, maintenant: Date): Note[] {
  const e = Math.round(borner(etoiles, 1, 5, NOTE_NEUTRE));
  return [...notes.filter((n) => n.id !== id), { id, etoiles: e, date: maintenant.toISOString() }];
}

/** Ajoute une montre en queue ; plafonné aux `PLAFOND_HISTORIQUE` plus récentes. */
export function ajouterMontre(historique: readonly Montre[], montre: Montre): Montre[] {
  return [...historique, montre].slice(-PLAFOND_HISTORIQUE);
}

/* ───────────── Profil de goût (§5.1) ───────────── */

/**
 * score(t) = Σ (étoiles − 3) / (n(t) + k). Les notes d'une œuvre sortie du
 * catalogue sont ignorées (on ne connaît plus ses étiquettes).
 */
export function calculerProfil(notes: readonly Note[], catalogue: readonly Fiche[], maintenant: Date): Profil {
  const parId = new Map(catalogue.map((f) => [f.id, f]));
  const somme = new Map<string, number>();
  const compte = new Map<string, number>();
  for (const n of notes) {
    const f = parId.get(n.id);
    if (!f) continue;
    for (const t of etiquettes(f)) {
      somme.set(t, (somme.get(t) ?? 0) + (n.etoiles - NOTE_NEUTRE));
      compte.set(t, (compte.get(t) ?? 0) + 1);
    }
  }
  const scores: Record<string, number> = {};
  for (const [t, s] of somme) scores[t] = s / ((compte.get(t) ?? 0) + K_LISSAGE);
  return { scores, calculeLe: maintenant.toISOString() };
}

/** Score prédit d'une œuvre : moyenne des scores de ses étiquettes (0 pour une étiquette inconnue). */
export function scorePredit(f: Fiche, profil: Profil): number {
  const ts = etiquettes(f);
  if (ts.length === 0) return 0;
  let total = 0;
  for (const t of ts) total += profil.scores[t] ?? 0;
  return total / ts.length;
}

/** Les `n` meilleures et `n` pires étiquettes — pour le bilan du journal (§5.4). */
export function meilleuresEtPires(profil: Profil, n = 5): { meilleures: string[]; pires: string[] } {
  const tri = Object.entries(profil.scores).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const fmt = ([t, s]: [string, number]) => `${t} (${s.toFixed(2)})`;
  return {
    meilleures: tri.filter(([, s]) => s > 0).slice(0, n).map(fmt),
    pires: tri.filter(([, s]) => s < 0).reverse().slice(0, n).map(fmt),
  };
}

/** Le dernier passage hebdomadaire date-t-il de plus de 7 jours (ou n'a-t-il jamais eu lieu) ? */
export function passageDu(dernier: string | null | undefined, maintenant: Date): boolean {
  if (!dernier) return true;
  const t = Date.parse(dernier);
  if (!Number.isFinite(t)) return true;
  return maintenant.getTime() - t > JOURS_ENTRE_PASSAGES * JOUR_MS;
}

/* ───────────── Admissibilité et diversité (§5.2) ───────────── */

/**
 * Œuvres que le tirage a le droit de montrer :
 *  - jamais une œuvre notée 1 étoile ;
 *  - rien de ce qui a été montré dans les `FENETRE_NON_REPETITION` dernières
 *    conversations, SAUF une œuvre notée 5 étoiles dont la dernière montre date
 *    de 60 jours ou plus.
 */
export function admissibles(
  catalogue: readonly Fiche[],
  historique: readonly Montre[],
  notes: readonly Note[],
  maintenant: Date,
): Fiche[] {
  const note = new Map(notes.map((n) => [n.id, n.etoiles]));
  const fenetre = new Map<string, string>(); // id → date de la dernière montre dans la fenêtre
  for (const m of historique.slice(-FENETRE_NON_REPETITION)) fenetre.set(m.id, m.date);
  return catalogue.filter((f) => {
    const e = note.get(f.id);
    if (e === 1) return false;
    const vue = fenetre.get(f.id);
    if (vue === undefined) return true;
    if (e !== 5) return false;
    const t = Date.parse(vue);
    return Number.isFinite(t) && maintenant.getTime() - t >= JOURS_RETOUR_CINQ_ETOILES * JOUR_MS;
  });
}

/** Les `n` derniers fonds montrés, résolus dans le catalogue (ceux qui en sont sortis sont ignorés). */
function precedents(catalogue: readonly Fiche[], historique: readonly Montre[], n: number): Fiche[] {
  if (n <= 0) return [];
  const parId = new Map(catalogue.map((f) => [f.id, f]));
  return historique
    .slice(-n)
    .map((m) => parId.get(m.id))
    .filter((f): f is Fiche => f !== undefined);
}

/**
 * Écarte les fiches trop proches des fonds précédents. Un lieu diffère par sa
 * famille et sa région ; une œuvre par son créateur et son mouvement (exiger une
 * autre famille forcerait une sculpture après chaque peinture).
 */
function diversifier(candidats: Fiche[], prec: Fiche[]): Fiche[] {
  const createurs = new Set(prec.map((f) => f.createur).filter(valeurConnue));
  const mouvements = new Set(prec.map((f) => f.mouvement).filter(valeurConnue));
  const familles = new Set(prec.map((f) => f.famille).filter(valeurConnue));
  const regions = new Set(prec.map((f) => f.region).filter(valeurConnue));
  return candidats.filter((f) =>
    sourceDe(f) === "lieux"
      ? !familles.has(f.famille) && !regions.has(f.region)
      : !(f.createur && createurs.has(f.createur)) && !(f.mouvement && mouvements.has(f.mouvement)),
  );
}

/* ───────────── Tirage (§5.2) ───────────── */

/** Probabilités d'exploitation : softmax (température 0,5) sur le score prédit. Toutes strictement positives. */
export function probabilitesExploitation(candidats: readonly Fiche[], profil: Profil): number[] {
  if (candidats.length === 0) return [];
  const scores = candidats.map((f) => scorePredit(f, profil) / TEMPERATURE);
  const max = Math.max(...scores); // stabilité numérique
  const poids = scores.map((s) => Math.exp(s - max));
  const total = poids.reduce((a, b) => a + b, 0);
  return poids.map((p) => p / total);
}

/** Nombre de montres par étiquette sur l'historique conservé. */
export function etiquettesVues(catalogue: readonly Fiche[], historique: readonly Montre[]): Map<string, number> {
  const parId = new Map(catalogue.map((f) => [f.id, f]));
  const vues = new Map<string, number>();
  for (const m of historique) {
    const f = parId.get(m.id);
    if (!f) continue;
    for (const t of etiquettes(f)) vues.set(t, (vues.get(t) ?? 0) + 1);
  }
  return vues;
}

/** Rareté d'une fiche : moyenne, sur ses étiquettes, du nombre de fois où elles ont été vues (bas = peu vu). */
function rarete(f: Fiche, vues: Map<string, number>): number {
  const ts = etiquettes(f);
  if (ts.length === 0) return 0;
  return ts.reduce((s, t) => s + (vues.get(t) ?? 0), 0) / ts.length;
}

function pondere(candidats: Fiche[], probas: number[], rng: Rng): Fiche {
  const r = rng();
  let cumul = 0;
  for (let i = 0; i < candidats.length; i++) {
    cumul += probas[i];
    if (r < cumul) return candidats[i];
  }
  return candidats[candidats.length - 1];
}

export interface EntreeTirage {
  catalogue: readonly Fiche[];
  historique: readonly Montre[];
  notes: readonly Note[];
  profil: Profil;
  /** Part de découverte `p`, déjà bornée (voir `PART_DECOUVERTE`). */
  part: number;
  /** Sources actives ; absent : toutes. */
  sources?: SourcesActives;
  rng: Rng;
  maintenant: Date;
}

/** Tire une source selon `PARTS_SOURCES`, parmi celles qui ont des fiches ; pas d'aléa s'il n'y en a qu'une. */
function tirerSource(fiches: readonly Fiche[], rng: Rng): Fiche[] {
  const presentes = (Object.keys(PARTS_SOURCES) as Source[]).filter((s) => fiches.some((f) => sourceDe(f) === s));
  if (presentes.length <= 1) return [...fiches];
  let r = rng() * presentes.reduce((t, s) => t + PARTS_SOURCES[s], 0);
  const choisie = presentes.find((s) => (r -= PARTS_SOURCES[s]) < 0) ?? presentes[presentes.length - 1];
  return fiches.filter((f) => sourceDe(f) === choisie);
}

export interface Tirage {
  fiche: Fiche;
  mode: Mode;
}

/**
 * Tire le fond d'une nouvelle conversation, ou `null` si le catalogue est vide
 * ou ne contient que des œuvres notées 1 étoile.
 *
 * Ordre des règles, du plus dur au plus souple :
 *   1. admissibilité (1 étoile, fenêtre de non-répétition) — jamais levée,
 *      sauf catalogue ÉPUISÉ : on reprend alors l'œuvre la moins récemment
 *      montrée (hors 1 étoile) plutôt que de n'afficher rien ;
 *   2. source (art, IA, lieux), tirée selon `PARTS_SOURCES` ;
 *   3. diversité par rapport aux deux fonds précédents, levée par paliers si
 *      le catalogue ne la permet pas ;
 *   4. en découverte, préférence aux œuvres jamais montrées (si la diversité
 *      en laisse).
 */
export function tirerFond(e: EntreeTirage): Tirage | null {
  const part = borner(e.part, 0, 1, PART_DECOUVERTE.defaut);
  const mode: Mode = e.rng() < part ? "decouverte" : "exploitation";

  // Une source coupée ne sort jamais, même en repli.
  const actives = e.sources ?? SOURCES_DEFAUT;
  const ouvertes = e.catalogue.filter((f) => actives[sourceDe(f)]);
  const admises = admissibles(ouvertes, e.historique, e.notes, e.maintenant);
  if (admises.length === 0) return repli({ ...e, catalogue: ouvertes });
  const permis = tirerSource(admises, e.rng);

  const jamaisVues = new Set(permis.map((f) => f.id));
  for (const m of e.historique) jamaisVues.delete(m.id);

  let candidats: Fiche[] = [];
  for (const profondeur of [2, 1, 0]) {
    const apresDiversite = diversifier(permis, precedents(e.catalogue, e.historique, profondeur));
    if (apresDiversite.length === 0) continue;
    const neuves = mode === "decouverte" ? apresDiversite.filter((f) => jamaisVues.has(f.id)) : [];
    candidats = neuves.length > 0 ? neuves : apresDiversite;
    break;
  }
  if (candidats.length === 0) return null;

  if (mode === "decouverte") {
    // Les moins vues d'abord ; à égalité, le hasard départage.
    const vues = etiquettesVues(e.catalogue, e.historique);
    const raretes = candidats.map((f) => rarete(f, vues));
    const mini = Math.min(...raretes);
    const ex = candidats.filter((_, i) => raretes[i] - mini < 1e-9);
    return { fiche: ex[Math.min(ex.length - 1, Math.floor(e.rng() * ex.length))], mode };
  }
  return { fiche: pondere(candidats, probabilitesExploitation(candidats, e.profil), e.rng), mode };
}

/** Catalogue épuisé : l'œuvre (hors 1 étoile) montrée il y a le plus longtemps, ou jamais. */
function repli(e: EntreeTirage): Tirage | null {
  const note = new Map(e.notes.map((n) => [n.id, n.etoiles]));
  const derniere = new Map<string, number>();
  e.historique.forEach((m, i) => derniere.set(m.id, i));
  const restantes = e.catalogue.filter((f) => note.get(f.id) !== 1);
  if (restantes.length === 0) return null;
  const rang = (f: Fiche) => derniere.get(f.id) ?? -1;
  const fiche = restantes.reduce((a, b) => (rang(b) < rang(a) ? b : a));
  return { fiche, mode: "exploitation" };
}

/* ───────────── Axes du rafraîchissement hebdomadaire (§5.4) ───────────── */

export interface Axe {
  type: "mouvement" | "createur" | "region";
  qid: string;
  libelle: string;
  origine: "proche" | "hasard";
}

/** Continents connus de Wikidata : le « hasard » y puise, même si le catalogue n'en montre encore aucun. */
export const CONTINENTS: readonly { qid: string; libelle: string }[] = [
  { qid: "Q46", libelle: "Europe" },
  { qid: "Q48", libelle: "Asie" },
  { qid: "Q15", libelle: "Afrique" },
  { qid: "Q49", libelle: "Amérique du Nord" },
  { qid: "Q18", libelle: "Amérique du Sud" },
  { qid: "Q538", libelle: "Océanie" },
];

function melanger<T>(xs: readonly T[], rng: Rng): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Moitié d'axes PROCHES des étiquettes les mieux notées (même mouvement,
 * créateur ou région), moitié tirés AU HASARD dans les régions les moins
 * montrées (jamais montrées d'abord). `total` axes au plus.
 */
export function axesDeRafraichissement(
  catalogue: readonly Fiche[],
  profil: Profil,
  historique: readonly Montre[],
  rng: Rng,
  total = 6,
): Axe[] {
  const nProches = Math.ceil(total / 2);
  const nHasard = total - nProches;

  // QID et libellé de chaque étiquette connue, pour viser une requête.
  const refs = new Map<string, Axe>();
  for (const f of catalogue) {
    const poser = (type: Axe["type"], qid: string | undefined, valeur: string | undefined) => {
      if (qid && valeurConnue(valeur)) refs.set(`${type}:${valeur}`, { type, qid, libelle: valeur, origine: "proche" });
    };
    poser("mouvement", f.refs?.mouvement, f.mouvement);
    poser("createur", f.refs?.createur, f.createur);
    poser("region", f.refs?.region, f.region);
  }
  const proches: Axe[] = Object.entries(profil.scores)
    .filter(([t, s]) => s > 0 && refs.has(t))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, nProches)
    .map(([t]) => refs.get(t) as Axe);

  const vues = etiquettesVues(catalogue, historique);
  const pris = new Set(proches.map((a) => `${a.type}:${a.qid}`));
  const zones = CONTINENTS.map((c) => ({ ...c, vues: vues.get(`region:${c.libelle}`) ?? 0 }));
  const mini = Math.min(...zones.map((z) => z.vues));
  const hasard: Axe[] = melanger(
    zones.filter((z) => z.vues === mini),
    rng,
  )
    .filter((z) => !pris.has(`region:${z.qid}`))
    .slice(0, nHasard)
    .map((z) => ({ type: "region", qid: z.qid, libelle: z.libelle, origine: "hasard" }));

  return [...proches, ...hasard];
}

/* ───────────── Lecture défensive des documents persistés ───────────── */

function estObjet(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function lireNotes(raw: unknown): Note[] {
  const liste = estObjet(raw) && Array.isArray(raw.notes) ? raw.notes : [];
  return liste.flatMap((n): Note[] => {
    if (!estObjet(n) || typeof n.id !== "string" || typeof n.etoiles !== "number" || typeof n.date !== "string") return [];
    if (n.etoiles < 1 || n.etoiles > 5) return [];
    return [{ id: n.id, etoiles: Math.round(n.etoiles), date: n.date }];
  });
}

export function lireHistorique(raw: unknown): Montre[] {
  const liste = estObjet(raw) && Array.isArray(raw.montres) ? raw.montres : [];
  return liste
    .flatMap((m): Montre[] => {
      if (!estObjet(m) || typeof m.id !== "string" || typeof m.date !== "string") return [];
      return [{ id: m.id, date: m.date, mode: m.mode === "decouverte" ? "decouverte" : "exploitation" }];
    })
    .slice(-PLAFOND_HISTORIQUE);
}

export function lireProfil(raw: unknown): Profil {
  const scores: Record<string, number> = {};
  if (estObjet(raw) && estObjet(raw.scores)) {
    for (const [t, s] of Object.entries(raw.scores)) if (typeof s === "number" && Number.isFinite(s)) scores[t] = s;
  }
  return { scores, calculeLe: estObjet(raw) && typeof raw.calculeLe === "string" ? raw.calculeLe : null };
}
