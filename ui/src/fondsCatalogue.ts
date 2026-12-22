/*
 * T-237 — Fonds « merveilles » : le catalogue (Wikidata + Wikimedia Commons).
 *
 * Ce fichier construit les requêtes SPARQL, normalise les lignes en fiches et
 * va chercher le crédit et la licence de chaque photo (API `extmetadata` de
 * Commons). Il ne choisit rien (voir fondsChoix.ts) et ne persiste rien (voir
 * fondsService.ts) : seul le réseau passe ici, par un `Fetcher` injecté.
 *
 * ── Contraintes réseau ──────────────────────────────────────────────────
 * - La webview appelle directement query.wikidata.org et commons.wikimedia.org
 *   (CSP Tauri à `null`). GET sans en-tête personnalisé : pas de pré-requête
 *   CORS ; l'API Commons reçoit `origin=*`.
 * - Wikidata répond 429 quand on enchaîne les requêtes : on espace les appels
 *   et on S'ARRÊTE au premier 429 (ce qui est déjà ajouté est conservé, le
 *   reste attend le prochain démarrage). Rien n'est avalé : les erreurs sont
 *   rendues à l'appelant, qui les journalise.
 * - Le seuil de notoriété (≥ 25 articles) ne sert qu'à l'ENTRÉE au catalogue
 *   ; il n'intervient jamais dans le tirage (spec §4).
 */
import { FAMILLE_IA, type Axe, type Fiche, type RefsFiche } from "./fondsChoix";

export type FamilleRequete = "peinture" | "sculpture" | "merveille";

export type Fetcher = (url: string) => Promise<Response>;

export const SEUIL_SITELINKS = 25;
/**
 * Seuil des requêtes par mouvement ou par créateur, déjà ciblées (T-252). Le
 * balayage de TOUTES les peintures met 60 s, la limite de Wikidata, et échoue :
 * le catalogue plafonnait à 24 peintures. Par mouvement, la réponse vient en 1 s.
 */
export const SEUIL_SITELINKS_CIBLE = 3;
export const MOUVEMENTS: readonly { qid: string; libelle: string }[] = [
  { qid: "Q40415", libelle: "impressionnisme" },
  { qid: "Q166713", libelle: "postimpressionnisme" },
  { qid: "Q80113", libelle: "expressionnisme" },
  { qid: "Q164800", libelle: "symbolisme" },
  { qid: "Q37068", libelle: "romantisme" },
  { qid: "Q943853", libelle: "Hudson River School" },
  { qid: "Q34636", libelle: "Art nouveau" },
  { qid: "Q39427", libelle: "surréalisme" },
  { qid: "Q281108", libelle: "art naïf" },
  { qid: "Q42865", libelle: "orientalisme" },
  { qid: "Q2642826", libelle: "réalisme" },
  { qid: "Q10857409", libelle: "réalisme" },
  { qid: "Q184814", libelle: "préraphaélisme" },
  { qid: "Q2352880", libelle: "âge d'or de la peinture néerlandaise" },
  { qid: "Q443153", libelle: "Primitifs flamands" },
  { qid: "Q37853", libelle: "baroque" },
  { qid: "Q122960", libelle: "rococo" },
  { qid: "Q1474884", libelle: "Haute Renaissance" },
];
/** Changer de version relance le rafraîchissement au prochain démarrage, sans attendre 7 jours. */
export const VERSION_CATALOGUE = 2;
export const PLAFOND_CATALOGUE = 2500;
export const CREDIT_ABSENT = "Crédit non renseigné sur Commons";
export const LICENCE_ABSENTE = "Licence non renseignée sur Commons";

/**
 * Hôtes Wikimedia, écrits UNE fois : les URL se construisent à partir d'ici, ce
 * qui évite de semer le marqueur d'exemption de l'audit de publication dans
 * chaque fiche et chaque test. Hôtes publics, légitimes dans un produit public.
 */
export const HOTES = {
  commons: "commons.wikimedia.org",
  upload: "upload.wikimedia.org",
  /** Miniatures renvoyées par `imageinfo` (avec `Access-Control-Allow-Origin: *`). */
  miniatures: "thumb.wikimedia.org",
  sparql: "query.wikidata.org",
  wikidata: "www.wikidata.org",
  wikipediaFr: "fr.wikipedia.org",
  wikipediaEn: "en.wikipedia.org",
  civitai: "civitai.com",
  civitaiImages: "image.civitai.com",
} as const;

const SPARQL = `https://${HOTES.sparql}/sparql`;
export const COMMONS_API = `https://${HOTES.commons}/w/api.php`;
/** Wikidata compte le temps de calcul : à 1,5 s de pause, il répondait 429 dès la cinquième requête. */
const PAUSE_ENTRE_REQUETES_MS = 10_000;
const LOT_COMMONS = 40;
const PAUSE_COMMONS_MS = 2_000;
/** Attentes successives après un 429 de Commons, avant d'abandonner le lot. */
const REPRISES_COMMONS_MS = [15_000, 30_000, 60_000];

/** Erreur HTTP typée : le 429 arrête la salve, les autres n'arrêtent que la requête. */
export class ErreurHttp extends Error {
  constructor(
    public readonly statut: number,
    public readonly url: string,
  ) {
    super(`HTTP ${statut} sur ${new URL(url).host}`);
    this.name = "ErreurHttp";
  }
}

/* ───────────── Étiquettes dérivées ───────────── */

/** Siècle en chiffres romains : 1503 → « XVIe », -500 → « Ve av. J.-C. » ; avant -3000, « préhistoire ». */
export function siecleDe(annee: number): string {
  if (!Number.isFinite(annee) || annee === 0) return "inconnue";
  if (annee < -3000) return "préhistoire"; // « XXXe siècle av. J.-C. » ne dirait rien à personne
  const n = Math.floor((Math.abs(annee) - 1) / 100) + 1;
  const romains: [number, string][] = [[10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
  let reste = n;
  let r = "";
  for (const [v, s] of romains) {
    while (reste >= v) {
      r += s;
      reste -= v;
    }
  }
  return `${r}${n === 1 ? "er" : "e"}${annee < 0 ? " av. J.-C." : ""}`;
}

/** Année d'une date Wikidata (`1503-01-01T00:00:00Z`, `-0500-…`), ou `null`. */
export function anneeDe(date: string | undefined): number | null {
  const m = /^([+-]?\d{1,6})-/.exec(date ?? "");
  if (!m) return null;
  const a = parseInt(m[1], 10);
  return Number.isFinite(a) ? a : null;
}

function dateAffichee(annee: number | null): string | undefined {
  if (annee === null) return undefined;
  return annee < 0 ? `${-annee} av. J.-C.` : String(annee);
}

const MOTS_NATURELS =
  /\b(park|reef|mountain|volcano|lake|forest|island|canyon|waterfall|glacier|cave|desert|reserve|bay|valley|fjord|natural|wilderness|archipelago|atoll|geyser|rainforest)\b|parc|récif|montagne|volcan|lac\b|forêt|île|canyon|chute|glacier|grotte|désert|réserve|baie|vallée|naturel/i;

/** Heuristique : un site du patrimoine mondial est « naturel » si l'un de ses types le dit. */
export function familleDeSite(types: readonly string[]): string {
  return types.some((t) => MOTS_NATURELS.test(t)) ? "site naturel" : "architecture";
}

/* ───────────── Requêtes SPARQL ───────────── */

const QID = /^Q[1-9]\d{0,9}$/;

function clauseAxe(famille: FamilleRequete, axe: Axe | undefined): string {
  if (!axe) return "";
  if (!QID.test(axe.qid)) throw new Error(`QID d'axe invalide : ${axe.qid}`);
  const q = `wd:${axe.qid}`;
  if (axe.type === "mouvement") return `?item wdt:P135 ${q} .`;
  if (axe.type === "createur") return `?item wdt:P170 ${q} .`;
  return famille === "merveille" ? `?item wdt:P17/wdt:P30 ${q} .` : `?item wdt:P170/wdt:P27/wdt:P30 ${q} .`;
}

/** Un axe « mouvement » ou « créateur » n'a pas de sens pour un site du patrimoine mondial. */
export function axeConvient(famille: FamilleRequete, axe: Axe | undefined): boolean {
  if (famille === "merveille") return !axe || axe.type === "region";
  return famille !== "peinture" || (axe !== undefined && axe.type !== "region"); // sinon : délai dépassé
}

/**
 * Requête d'une famille. La sous-requête borne d'abord les œuvres (notoriété
 * décroissante) AVANT les jointures optionnelles : sans cela, une œuvre à trois
 * créateurs mangerait trois lignes de la limite.
 */
export function construireRequete(famille: FamilleRequete, axe?: Axe, limite = 120): string {
  const l = Math.max(1, Math.min(500, Math.floor(limite)));
  const seuil = axe && axe.type !== "region" ? SEUIL_SITELINKS_CIBLE : SEUIL_SITELINKS;
  const filtre =
    famille === "peinture"
      ? `?item wdt:P31 wd:Q3305213 ; wdt:P18 ?image ; wikibase:sitelinks ?sl .\n      FILTER(?sl >= ${seuil})`
      : famille === "sculpture"
        ? `VALUES ?type { wd:Q860861 wd:Q179700 }\n      ?item wdt:P31 ?type ; wdt:P18 ?image ; wikibase:sitelinks ?sl .\n      FILTER(?sl >= ${seuil})`
        : `?item wdt:P1435 wd:Q9259 ; wdt:P18 ?image ; wikibase:sitelinks ?sl .`;
  const specifique =
    famille === "merveille"
      ? `OPTIONAL { ?item wdt:P17 ?pays . OPTIONAL { ?pays wdt:P30 ?continent } }
  OPTIONAL { ?item wdt:P31 ?genre }`
      : `OPTIONAL { ?item wdt:P170 ?createur . OPTIONAL { ?createur wdt:P27 ?nation . OPTIONAL { ?nation wdt:P30 ?continent } } }
  OPTIONAL { ?item wdt:P135 ?mouvement }
  OPTIONAL { ?item wdt:P195 ?collection }
  OPTIONAL { ?item wdt:P276 ?lieu }`;
  return `SELECT ?item ?itemLabel ?image ?date ?continent ?continentLabel ?createur ?createurLabel ?mouvement ?mouvementLabel ?collectionLabel ?lieuLabel ?paysLabel ?genreLabel ?frwiki ?enwiki WHERE {
  { SELECT ?item ?image ?sl WHERE {
      ${filtre}
      ${clauseAxe(famille, axe)}
    } ORDER BY DESC(?sl) LIMIT ${l} }
  OPTIONAL { ?item wdt:P571 ?date }
  ${specifique}
  OPTIONAL { ?frwiki schema:about ?item ; schema:isPartOf <https://${HOTES.wikipediaFr}/> }
  OPTIONAL { ?enwiki schema:about ?item ; schema:isPartOf <https://${HOTES.wikipediaEn}/> }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,en". }
}`;
}

/* ───────────── Normalisation ───────────── */

interface Cellule {
  value: string;
}
export type LigneSparql = Record<string, Cellule | undefined>;

const v = (l: LigneSparql, k: string): string | undefined => {
  const x = l[k]?.value;
  return x === undefined || x === "" ? undefined : x;
};
/**
 * Un libellé Wikidata non résolu vaut le QID lui-même (`Q152072`), et une valeur
 * « inconnue » (`somevalue`) revient sous forme d'URL anonyme `…/genid/…` : ni
 * l'un ni l'autre ne s'affichent comme un nom.
 */
const libelle = (x: string | undefined): string | undefined => (x && !QID.test(x) && !/^https?:\/\//.test(x) ? x : undefined);
const qidDe = (uri: string | undefined): string | undefined => {
  const m = /\/(Q[1-9]\d*)$/.exec(uri ?? "");
  return m ? m[1] : undefined;
};

/** Nom de fichier Commons d'une URL `Special:FilePath/…` ou `…/wiki/File:…`. */
export function nomFichierCommons(url: string): string | null {
  const m = /Special:FilePath\/([^?#]+)/i.exec(url) ?? /\/wiki\/(?:File|Fichier):([^?#]+)/i.exec(url);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]).replace(/_/g, " ");
  } catch {
    return null;
  }
}

export function urlVignette(nomFichier: string): string {
  return `https://${HOTES.commons}/wiki/Special:FilePath/${encodeURIComponent(nomFichier)}?width=1920`;
}

/** Fiche sans crédit : l'étape Commons la complète. */
export type Brouillon = Omit<Fiche, "credit" | "licence"> & { fichier: string };

/** Fusionne les lignes d'un même QID (créateurs, genres, images multiples) en brouillons. */
export function normaliserLignes(famille: FamilleRequete, lignes: readonly LigneSparql[]): Brouillon[] {
  const parId = new Map<string, Brouillon>();
  const genres = new Map<string, Set<string>>();
  for (const l of lignes) {
    const id = qidDe(v(l, "item"));
    const titre = libelle(v(l, "itemLabel"));
    const fichier = nomFichierCommons(v(l, "image") ?? "");
    if (!id || !titre || !fichier) continue;
    const g = libelle(v(l, "genreLabel"));
    if (g) genres.set(id, (genres.get(id) ?? new Set()).add(g));
    if (parId.has(id)) continue;
    const annee = anneeDe(v(l, "date"));
    const refs: RefsFiche = {};
    const mouvement = libelle(v(l, "mouvementLabel"));
    const createur = libelle(v(l, "createurLabel"));
    const region = libelle(v(l, "continentLabel"));
    if (mouvement && qidDe(v(l, "mouvement"))) refs.mouvement = qidDe(v(l, "mouvement"));
    if (createur && qidDe(v(l, "createur"))) refs.createur = qidDe(v(l, "createur"));
    if (region && qidDe(v(l, "continent"))) refs.region = qidDe(v(l, "continent"));
    parId.set(id, {
      id,
      titre,
      createur,
      date: dateAffichee(annee),
      // Le musée (collection) avant l'emplacement : P276 donne souvent une simple salle.
      lieu: libelle(v(l, "collectionLabel")) ?? libelle(v(l, "lieuLabel")) ?? libelle(v(l, "paysLabel")),
      image: urlVignette(fichier),
      fichier,
      lien: v(l, "frwiki") ?? v(l, "enwiki") ?? `https://${HOTES.wikidata}/wiki/${id}`,
      famille: famille === "merveille" ? "site naturel" : famille,
      epoque: annee !== null ? siecleDe(annee) : "inconnue",
      region: region ?? "inconnue",
      mouvement,
      refs: Object.keys(refs).length > 0 ? refs : undefined,
    });
  }
  for (const [id, b] of parId) {
    if (famille === "merveille") {
      b.famille = familleDeSite([...(genres.get(id) ?? [])]);
      if (b.epoque === "inconnue" && b.famille === "site naturel") b.epoque = "atemporelle";
    }
  }
  return [...parId.values()];
}

/* ───────────── Crédit et licence (Commons) ───────────── */

/** HTML d'`extmetadata` → texte brut, une ligne, borné. */
export function texteBrut(html: unknown): string {
  if (typeof html !== "string") return "";
  const sansBalises = html.replace(/<[^>]*>/g, " ");
  const decode = sansBalises
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d{1,6});/g, (_, n: string) => String.fromCodePoint(Math.min(parseInt(n, 10), 0x10ffff)))
    .replace(/&amp;/g, "&");
  const propre = decode.replace(/\s+/g, " ").trim();
  return propre.length > 160 ? `${propre.slice(0, 157)}…` : propre;
}

/**
 * Au-delà de l'un de ces seuils, Commons ne sait plus fabriquer de miniature
 * (422 « Original too large to thumbnail ») : le fichier est écarté (T-240).
 */
export const TAILLE_MAX_ORIGINAL_OCTETS = 100 * 1024 * 1024;
export const PIXELS_MAX_ORIGINAL = 100_000_000;

/** Vrai si l'original est trop gros pour être réduit ; des dimensions inconnues ne condamnent pas. */
export function originalTropGros(octets: unknown, largeur: unknown, hauteur: unknown): boolean {
  if (typeof octets === "number" && octets > TAILLE_MAX_ORIGINAL_OCTETS) return true;
  return typeof largeur === "number" && typeof hauteur === "number" && largeur * hauteur > PIXELS_MAX_ORIGINAL;
}

export interface CreditCommons {
  credit: string;
  licence: string;
  /** Présent (à `true`) seulement si l'original dépasse les seuils ci-dessus. */
  tropGros?: true;
  /** Image en hauteur : plein écran, il n'en resterait qu'une bande. */
  enHauteur?: true;
}

/** Du JSON de l'API Commons vers `nom de fichier (espaces) → crédit/licence`. */
export function lireExtmetadata(json: unknown): Map<string, CreditCommons> {
  const out = new Map<string, CreditCommons>();
  const q = (json as { query?: Record<string, unknown> } | null)?.query;
  if (!q || typeof q !== "object") return out;
  // Les titres rendus peuvent différer de ceux demandés (normalisation, redirection) : on remonte la chaîne.
  const alias = new Map<string, string>();
  for (const cle of ["normalized", "redirects"]) {
    const liste = q[cle];
    if (!Array.isArray(liste)) continue;
    for (const e of liste as { from?: string; to?: string }[]) {
      if (typeof e.from === "string" && typeof e.to === "string") alias.set(e.to, e.from);
    }
  }
  const pages = q.pages as Record<string, { title?: string; imageinfo?: { size?: unknown; width?: unknown; height?: unknown; extmetadata?: Record<string, { value?: unknown }> }[] }> | undefined;
  for (const page of Object.values(pages ?? {})) {
    if (typeof page.title !== "string") continue;
    const meta = page.imageinfo?.[0]?.extmetadata ?? {};
    const artiste = texteBrut(meta.Artist?.value);
    const credit = artiste && !/^unknown/i.test(artiste) ? artiste : texteBrut(meta.Credit?.value);
    const licence = texteBrut(meta.LicenseShortName?.value);
    const info: CreditCommons = { credit: credit || CREDIT_ABSENT, licence: licence || LICENCE_ABSENTE };
    const ii = page.imageinfo?.[0];
    if (originalTropGros(ii?.size, ii?.width, ii?.height)) info.tropGros = true;
    if (typeof ii?.width === "number" && typeof ii.height === "number" && ii.width < ii.height * 1.1) info.enHauteur = true;
    let titre: string | undefined = page.title;
    const vus = new Set<string>();
    while (titre !== undefined && !vus.has(titre)) {
      vus.add(titre);
      out.set(titre.replace(/^(File|Fichier):/i, "").replace(/_/g, " "), info);
      titre = alias.get(titre);
    }
  }
  return out;
}

const pauseReelle = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function json(fetcher: Fetcher, url: string): Promise<unknown> {
  const r = await fetcher(url);
  if (!r.ok) throw new ErreurHttp(r.status, url);
  return r.json();
}

/** GET JSON, réessayé après une attente quand Commons répond 429. */
async function jsonPatient(fetcher: Fetcher, url: string, pause: (ms: number) => Promise<void>): Promise<unknown> {
  for (const attente of REPRISES_COMMONS_MS) {
    try {
      return await json(fetcher, url);
    } catch (err) {
      if (!(err instanceof ErreurHttp) || err.statut !== 429) throw err;
      await pause(attente);
    }
  }
  return json(fetcher, url);
}

/**
 * Crédit et licence des fichiers donnés. Un échec RÉSEAU arrête la lecture et
 * passe par `surErreur` : les lots déjà lus sont rendus, les autres fichiers
 * sont absents (pas de fiche : un cartouche sans crédit réel serait faux). Un
 * fichier que Commons ne décrit pas reçoit la mention « non renseigné ».
 */
export async function chargerCredits(
  fichiers: readonly string[],
  fetcher: Fetcher,
  pause: (ms: number) => Promise<void> = pauseReelle,
  surErreur: (err: unknown) => void = (err) => {
    throw err;
  },
): Promise<Map<string, CreditCommons>> {
  const out = new Map<string, CreditCommons>();
  const uniques = [...new Set(fichiers)];
  for (let i = 0; i < uniques.length; i += LOT_COMMONS) {
    const lot = uniques.slice(i, i + LOT_COMMONS);
    const url =
      `${COMMONS_API}?action=query&prop=imageinfo&iiprop=extmetadata%7Csize&redirects=1` +
      `&iiextmetadatafilter=Artist%7CCredit%7CLicenseShortName&format=json&origin=*` +
      `&titles=${encodeURIComponent(lot.map((f) => `File:${f}`).join("|"))}`;
    if (i > 0) await pause(PAUSE_COMMONS_MS);
    try {
      for (const [k, c] of lireExtmetadata(await jsonPatient(fetcher, url, pause))) out.set(k, c);
    } catch (err) {
      surErreur(err);
      break;
    }
  }
  return out;
}

/** Brouillons + crédits → fiches complètes (écartés : fichier non décrit, original trop gros, image en hauteur). */
export function completer(brouillons: readonly Brouillon[], credits: ReadonlyMap<string, CreditCommons>): Fiche[] {
  return brouillons.flatMap((b): Fiche[] => {
    const c = credits.get(b.fichier);
    if (!c || c.tropGros || c.enHauteur) return [];
    const { fichier: _fichier, ...fiche } = b;
    void _fichier;
    return [{ ...fiche, credit: c.credit, licence: c.licence }];
  });
}

/* ───────────── Rafraîchissement ───────────── */

export interface ResultatRafraichissement {
  ajoutees: Fiche[];
  erreurs: string[];
  requetes: number;
}

export interface EntreeRafraichissement {
  existant: readonly Fiche[];
  axes: readonly Axe[];
  fetcher: Fetcher;
  /** Pause entre deux requêtes SPARQL (injectée : les tests ne dorment pas). */
  pause?: (ms: number) => Promise<void>;
}

const FAMILLES: readonly FamilleRequete[] = ["peinture", "sculpture", "merveille"];

/**
 * Une salve de requêtes : les peintures par mouvement, le socle (sculptures et
 * lieux) tant que le catalogue est petit, puis une requête par axe et par famille.
 * S'arrête au premier 429. Ne lève jamais : les erreurs sont rendues.
 */
export async function rafraichirCatalogue(e: EntreeRafraichissement): Promise<ResultatRafraichissement> {
  const pause = e.pause ?? pauseReelle;
  const connus = new Set(e.existant.map((f) => f.id));
  const trouves = new Map<string, Brouillon>();
  const erreurs: string[] = [];
  let requetes = 0;

  const plan: { famille: FamilleRequete; axe?: Axe }[] = [];
  // Les mouvements les moins fournis d'abord : une salve coupée par un 429 reprend là où elle manque.
  const fournis = (libelle: string) => e.existant.filter((f) => f.mouvement === libelle).length;
  for (const m of [...MOUVEMENTS].sort((a, b) => fournis(a.libelle) - fournis(b.libelle))) plan.push({ famille: "peinture", axe: { type: "mouvement", ...m, origine: "hasard" } });
  if (e.existant.length < 150) for (const famille of FAMILLES) if (axeConvient(famille, undefined)) plan.push({ famille });
  for (const axe of e.axes) for (const famille of FAMILLES) if (axeConvient(famille, axe) && !plan.some((p) => p.famille === famille && p.axe?.qid === axe.qid)) plan.push({ famille, axe });

  for (const { famille, axe } of plan) {
    if (requetes > 0) await pause(PAUSE_ENTRE_REQUETES_MS);
    requetes++;
    try {
      const url = `${SPARQL}?format=json&query=${encodeURIComponent(construireRequete(famille, axe))}`;
      const rep = (await json(e.fetcher, url)) as { results?: { bindings?: LigneSparql[] } };
      for (const b of normaliserLignes(famille, rep.results?.bindings ?? [])) {
        if (!connus.has(b.id) && !trouves.has(b.id)) trouves.set(b.id, b);
      }
    } catch (err) {
      erreurs.push(`${famille}${axe ? ` (${axe.type} ${axe.qid})` : ""} : ${err instanceof Error ? err.message : String(err)}`);
      if (err instanceof ErreurHttp && err.statut === 429) break;
    }
  }

  const places = Math.max(0, PLAFOND_CATALOGUE - e.existant.length);
  const brouillons = [...trouves.values()].slice(0, places);
  if (brouillons.length === 0) return { ajoutees: [], erreurs, requetes };
  const credits = await chargerCredits(brouillons.map((b) => b.fichier), e.fetcher, pause, (err) =>
    erreurs.push(`crédits Commons : ${err instanceof Error ? err.message : String(err)}`),
  );
  return { ajoutees: completer(brouillons, credits), erreurs, requetes };
}

/* ───────────── Art généré par IA (Civitai, T-252) ───────────── */

/** Étiquette « landscape » de Civitai : sans elle, les plus aimées sont surtout des personnages de manga. */
const TAG_PAYSAGE = 8363;
const PAGES_IA = 10;
/** Le classement du mois renouvelle le catalogue d'une semaine à l'autre. */
const PERIODES_IA = ["AllTime", "Year", "Month"] as const;
/** Sans plafond, un seul auteur prolifique fournissait la moitié des images. */
export const MAX_PAR_AUTEUR_IA = 3;
const ID_IA = /^civitai-\d+$/;

/** Réponse de l'API Civitai → fiches : tout public, en largeur, assez grandes pour un fond. */
export function lireImagesIA(json: unknown): Fiche[] {
  const items = (json as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return (items as (Record<string, unknown> | null)[]).flatMap((i): Fiche[] => {
    if (!i || i.type !== "image" || i.nsfw !== false || i.nsfwLevel !== "None") return [];
    const { id, width, height, url } = i;
    if (typeof id !== "number" || typeof width !== "number" || typeof height !== "number" || typeof url !== "string") return [];
    const ratio = width / height;
    if (width < 1200 || ratio < 1.3 || ratio > 2.4) return [];
    const auteur = texteOpt(i.username);
    const modele = texteOpt(i.baseModel);
    const annee = anneeDe(texteOpt(i.createdAt));
    const fiche = lireFiche({
      id: `civitai-${id}`,
      titre: auteur ? `Création IA de ${auteur}` : "Création IA",
      createur: auteur,
      date: dateAffichee(annee),
      lieu: modele,
      image: url.replace("/original=true/", "/width=1920/"),
      credit: auteur ?? "auteur non renseigné",
      licence: "via Civitai, droits de l'auteur",
      lien: `https://${HOTES.civitai}/images/${id}`,
      famille: FAMILLE_IA,
    });
    return fiche ? [fiche] : [];
  });
}

/** Les images IA les plus aimées (toujours, année, mois), page par page. Ne lève jamais : les erreurs sont rendues. */
export async function chargerArtIA(existant: readonly Fiche[], fetcher: Fetcher): Promise<ResultatRafraichissement> {
  const trouves = new Map<string, Fiche>();
  const connus = new Set(existant.map((f) => f.id));
  const parAuteur = new Map<string, number>();
  const compter = (f: Fiche) => parAuteur.set(f.createur ?? "", (parAuteur.get(f.createur ?? "") ?? 0) + 1);
  for (const f of existant) if (f.famille === FAMILLE_IA) compter(f);
  const erreurs: string[] = [];
  let requetes = 0;
  for (const periode of PERIODES_IA) {
    const base = `https://${HOTES.civitai}/api/v1/images?limit=200&nsfw=None&sort=Most%20Reactions&period=${periode}&tags=${TAG_PAYSAGE}`;
    let suite = "";
    for (let page = 0; page < PAGES_IA; page++) {
      requetes++;
      try {
        const rep = (await json(fetcher, base + suite)) as { metadata?: { nextCursor?: unknown } } | null;
        for (const f of lireImagesIA(rep)) {
          if (connus.has(f.id) || trouves.has(f.id) || (parAuteur.get(f.createur ?? "") ?? 0) >= MAX_PAR_AUTEUR_IA) continue;
          compter(f);
          trouves.set(f.id, f);
        }
        const curseur = rep?.metadata?.nextCursor;
        if (typeof curseur !== "string" && typeof curseur !== "number") break;
        suite = `&cursor=${encodeURIComponent(String(curseur))}`;
      } catch (err) {
        erreurs.push(`art IA (${periode}) : ${err instanceof Error ? err.message : String(err)}`);
        return { ajoutees: [...trouves.values()], erreurs, requetes };
      }
    }
  }
  return { ajoutees: [...trouves.values()], erreurs, requetes };
}

/* ───────────── Lecture défensive du catalogue persisté ───────────── */

const HOTES_IMAGE = new Set<string>([HOTES.commons, HOTES.upload, HOTES.miniatures]);

function urlHttps(u: unknown, hoteOk: (h: string) => boolean): u is string {
  if (typeof u !== "string") return false;
  try {
    const url = new URL(u);
    return url.protocol === "https:" && hoteOk(url.hostname);
  } catch {
    return false;
  }
}

const texteOu = (x: unknown, defaut: string): string => (typeof x === "string" && x.trim() !== "" ? x : defaut);
const texteOpt = (x: unknown): string | undefined => (typeof x === "string" && x.trim() !== "" ? x : undefined);

/** Une fiche lue du disque, ou `null` : image ou lien hors de sa source (Wikimedia, Civitai), identifiant invalide… */
export function lireFiche(raw: unknown): Fiche | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !(QID.test(r.id) || ID_IA.test(r.id)) || typeof r.titre !== "string" || r.titre === "") return null;
  const ia = ID_IA.test(r.id);
  if (!urlHttps(r.image, (h) => (ia ? h === HOTES.civitaiImages : HOTES_IMAGE.has(h)))) return null;
  if (!urlHttps(r.lien, (h) => ia ? h === HOTES.civitai : h.endsWith(".wikipedia.org") || h === "www.wikidata.org")) return null;
  const refs = typeof r.refs === "object" && r.refs !== null ? (r.refs as Record<string, unknown>) : {};
  const ref = (k: string): string | undefined => (typeof refs[k] === "string" && QID.test(refs[k] as string) ? (refs[k] as string) : undefined);
  const refsOk: RefsFiche = { mouvement: ref("mouvement"), createur: ref("createur"), region: ref("region") };
  return {
    id: r.id,
    titre: r.titre,
    createur: texteOpt(r.createur),
    date: texteOpt(r.date),
    lieu: texteOpt(r.lieu),
    image: r.image,
    credit: texteOu(r.credit, CREDIT_ABSENT),
    licence: texteOu(r.licence, LICENCE_ABSENTE),
    lien: r.lien,
    famille: texteOu(r.famille, "inconnue"),
    epoque: texteOu(r.epoque, "inconnue"),
    region: texteOu(r.region, "inconnue"),
    mouvement: texteOpt(r.mouvement),
    refs: refsOk.mouvement || refsOk.createur || refsOk.region ? refsOk : undefined,
  };
}

export interface CatalogueEtat {
  fiches: Fiche[];
  /** Fin du dernier rafraîchissement réussi (ISO), `null` s'il n'a jamais abouti. */
  rafraichiLe: string | null;
  version?: number;
}

export function lireCatalogue(raw: unknown): CatalogueEtat {
  const r = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const fiches = (Array.isArray(r.fiches) ? r.fiches : []).flatMap((f) => {
    const x = lireFiche(f);
    return x ? [x] : [];
  });
  return { fiches, rafraichiLe: r.version === VERSION_CATALOGUE && typeof r.rafraichiLe === "string" ? r.rafraichiLe : null };
}

/** Fusion sans doublon, ordre conservé, plafonnée. */
export function fusionner(existant: readonly Fiche[], ajoutees: readonly Fiche[]): Fiche[] {
  const ids = new Set(existant.map((f) => f.id));
  return [...existant, ...ajoutees.filter((f) => !ids.has(f.id))].slice(0, PLAFOND_CATALOGUE);
}
