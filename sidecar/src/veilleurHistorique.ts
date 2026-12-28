/*
 * Veilleur du relais — HISTORIQUE consultable (T-232),
 * `<config>/net.duvam.iaction/veilleur/historique.jsonl` (hors projet : un
 * agent ne l'écrit jamais ; il le LIT par l'outil `veilleur_historique`).
 *
 * Pourquoi : `etat.json` liste les messages traités sans leur texte, `fils.json`
 * est purgé à 8 jours (voulu) et le journal ne dit ni la session ni l'objet.
 * Une fois le message retiré de la boîte, seul le transcript gardait la demande.
 *
 * Ajout seul (`appendFile`), jamais purgé ni réécrit par le veilleur. Une ligne
 * JSON par ÉTAPE d'un message :
 * - `recu`    : le texte de la demande, et ses pièces (T-244) : nom et
 *   emplacement dans le projet, ou raison du refus ;
 * - `lance`   : dès le chunk `init` (session, compte, dossier de sessions) ;
 * - `termine` : le texte de la réponse TEL QU'IL EST PARTI (le texte de
 *   remplacement si elle a été retenue pour secret), statut et coût.
 * Chaque texte est borné à 64 Ko (coupé sur une frontière de caractère) et
 * marqué `tronque`.
 *
 * Jamais bloquant : une écriture qui échoue donne une ligne `warn` au journal
 * et le tour continue (`noter` ne lève jamais). `dossierSessions` est le
 * `CLAUDE_CONFIG_DIR` EFFECTIF : le compte `perso` n'en ajoute aucun, le CLI
 * écrit alors dans celui de l'environnement de lancement de l'appli, sinon
 * dans `~/.claude`.
 *
 * Lecture : `chercherHistorique` (pure, dépendances injectées), une entrée par
 * message, insensible à la casse et aux accents ; elle cherche aussi dans les
 * noms et emplacements des pièces reçues.
 */

import { createReadStream, promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

import { globalConfigRoot } from "./appPaths.js";
import { fold } from "./chatHistory.js";
import { envCompte } from "./compteClaude.js";
import type { JournalVeilleur } from "./veilleurCycle.js";

/** Taille maximale d'un texte gardé (octets UTF-8). */
export const TEXTE_MAX_OCTETS = 64 * 1024;
/** Longueur maximale de l'objet (caractères). */
export const OBJET_MAX = 120;
/** Résultats rendus au plus par la recherche. */
export const RESULTATS_MAX = 20;
/** Caractères d'extrait de part et d'autre d'une correspondance. */
const RAYON_EXTRAIT = 160;

export type EtapeHistorique = "recu" | "lance" | "termine";

/** Pièce d'une demande : écrite (`chemin`, relatif au projet) ou refusée (`refus`). */
export interface PieceHistorique {
  nom: string;
  chemin?: string;
  refus?: string;
}

export interface EntreeHistorique {
  etape: EtapeHistorique;
  id: string;
  fil: string;
  de: string;
  /** Texte de la demande : l'objet en est la 1re ligne non vide. */
  demande: string;
  /** Texte propre à l'étape : la demande (`recu`) ou la réponse partie (`termine`). */
  texte?: string;
  statut?: string;
  coutUsd?: number | null;
  sessionId?: string;
  compte?: string;
  dossierSessions?: string;
  /** Pièces reçues avec la demande (ligne `recu`). */
  pieces?: PieceHistorique[];
}

export interface Historique {
  /** Ajoute une ligne. Ne lève jamais : un échec devient une ligne `warn`. */
  noter(e: EntreeHistorique): Promise<void>;
  /** Chemin du fichier (lecture par l'outil). */
  chemin: string;
}

export function cheminHistoriqueDefaut(): string {
  return path.join(globalConfigRoot(), "veilleur", "historique.jsonl");
}

/** 1re ligne non vide, 120 caractères au plus (« … » en fin si coupée). */
export function objetDe(texte: string): string {
  const ligne = texte.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  const lettres = Array.from(ligne);
  return lettres.length <= OBJET_MAX ? ligne : `${lettres.slice(0, OBJET_MAX - 1).join("")}…`;
}

/** Texte borné à `max` octets UTF-8, coupé sur une frontière de caractère. */
export function borner(texte: string, max: number = TEXTE_MAX_OCTETS): { texte: string; tronque: boolean } {
  const tampon = Buffer.from(texte, "utf8");
  if (tampon.length <= max) return { texte, tronque: false };
  let fin = max;
  // Octet de continuation (10xxxxxx) à la coupure : on recule au début du caractère.
  while (fin > 0 && (tampon[fin] & 0xc0) === 0x80) fin -= 1;
  return { texte: tampon.subarray(0, fin).toString("utf8"), tronque: true };
}

/**
 * `CLAUDE_CONFIG_DIR` effectif d'un tour du compte `perso` : celui que le
 * compte ajoute (aucun), sinon celui de l'environnement de l'appli, sinon `~/.claude`.
 */
export function dossierSessionsEffectif(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const plein = (v: string | undefined): v is string => typeof v === "string" && v.trim() !== "";
  const ajoute = envCompte("perso").CLAUDE_CONFIG_DIR;
  if (plein(ajoute)) return ajoute;
  if (plein(env.CLAUDE_CONFIG_DIR)) return env.CLAUDE_CONFIG_DIR;
  return path.join(home, ".claude");
}

export function creerHistorique(chemin: string = cheminHistoriqueDefaut(), journal: JournalVeilleur = () => {}, maintenant: () => number = Date.now): Historique {
  return {
    chemin,
    async noter(e) {
      try {
        const brut = e.texte === undefined ? null : borner(e.texte);
        const ligne = {
          le: new Date(maintenant()).toISOString(),
          etape: e.etape,
          id: e.id,
          fil: e.fil,
          de: e.de,
          objet: objetDe(e.demande),
          statut: e.statut ?? e.etape,
          ...(e.coutUsd !== undefined ? { coutUsd: e.coutUsd } : {}),
          ...(e.sessionId ? { sessionId: e.sessionId } : {}),
          ...(e.compte ? { compte: e.compte } : {}),
          ...(e.dossierSessions ? { dossierSessions: e.dossierSessions } : {}),
          ...(e.pieces && e.pieces.length > 0 ? { pieces: e.pieces } : {}),
          ...(brut ? { texte: brut.texte, ...(brut.tronque ? { tronque: true } : {}) } : {}),
        };
        await fsp.mkdir(path.dirname(chemin), { recursive: true });
        await fsp.appendFile(chemin, `${JSON.stringify(ligne)}\n`, "utf8");
      } catch (err) {
        try {
          journal("warn", "historique du veilleur non écrit : le tour continue", { id: e.id, etape: e.etape, cause: err instanceof Error ? err.message : String(err) });
        } catch {
          // Le journal lui-même ne doit jamais faire échouer un tour.
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Lecture et recherche
// ---------------------------------------------------------------------------

export interface MessageHistorique {
  id: string;
  fil: string;
  de: string;
  objet: string;
  /** Date de réception (1re étape connue), ISO. */
  recuLe: string;
  /** Date de la dernière étape connue, ISO. */
  dernierLe: string;
  etape: EtapeHistorique;
  statut: string;
  coutUsd: number | null;
  sessionId?: string;
  compte?: string;
  dossierSessions?: string;
  demande?: string;
  reponse?: string;
  demandeTronquee: boolean;
  reponseTronquee: boolean;
  pieces?: PieceHistorique[];
}

export interface ParametresRecherche {
  query?: string;
  /** Date ISO (« 2026-11-20 » ou avec heure) : seuls les messages reçus depuis. */
  depuis?: string;
  fil?: string;
}

export type ResultatRecherche =
  | { ok: true; messages: MessageHistorique[]; total: number; lus: number; illisibles: number }
  | { ok: false; message: string };

const ETAPES = new Set<string>(["recu", "lance", "termine"]);
const texteNonVide = (v: unknown): v is string => typeof v === "string" && v !== "";

/** Pièces d'une ligne, en ne gardant que les entrées bien formées. */
function lirePieces(v: unknown): PieceHistorique[] {
  if (!Array.isArray(v)) return [];
  const pieces: PieceHistorique[] = [];
  for (const p of v as unknown[]) {
    if (typeof p !== "object" || p === null) continue;
    const o = p as Record<string, unknown>;
    if (!texteNonVide(o.nom)) continue;
    pieces.push({ nom: o.nom, ...(texteNonVide(o.chemin) ? { chemin: o.chemin } : {}), ...(texteNonVide(o.refus) ? { refus: o.refus } : {}) });
  }
  return pieces;
}

/** Charge le fichier : une entrée par message, étapes fusionnées (la dernière ligne l'emporte). */
async function chargerMessages(chemin: string): Promise<{ messages: Map<string, MessageHistorique>; lus: number; illisibles: number } | null> {
  const messages = new Map<string, MessageHistorique>();
  let lus = 0;
  let illisibles = 0;
  const flux = createReadStream(chemin, { encoding: "utf8" });
  try {
    for await (const ligne of readline.createInterface({ input: flux, crlfDelay: Infinity })) {
      if (ligne.trim() === "") continue;
      let o: unknown;
      try {
        o = JSON.parse(ligne);
      } catch {
        illisibles += 1;
        continue;
      }
      if (typeof o !== "object" || o === null || Array.isArray(o)) {
        illisibles += 1;
        continue;
      }
      const r = o as Record<string, unknown>;
      if (!texteNonVide(r.id) || !texteNonVide(r.le) || !texteNonVide(r.etape) || !ETAPES.has(r.etape) || Number.isNaN(Date.parse(r.le))) {
        illisibles += 1;
        continue;
      }
      lus += 1;
      const de = texteNonVide(r.de) ? r.de : "?";
      const cle = `${de}\u0000${r.id}`;
      const etape = r.etape as EtapeHistorique;
      const m: MessageHistorique =
        messages.get(cle) ??
        { id: r.id, fil: "?", de, objet: "", recuLe: r.le, dernierLe: r.le, etape, statut: etape, coutUsd: null, demandeTronquee: false, reponseTronquee: false };
      if (Date.parse(r.le) < Date.parse(m.recuLe)) m.recuLe = r.le;
      if (Date.parse(r.le) >= Date.parse(m.dernierLe)) {
        m.dernierLe = r.le;
        m.etape = etape;
        m.statut = texteNonVide(r.statut) ? r.statut : etape;
      }
      if (texteNonVide(r.fil)) m.fil = r.fil;
      if (texteNonVide(r.objet)) m.objet = r.objet;
      if (typeof r.coutUsd === "number" && Number.isFinite(r.coutUsd)) m.coutUsd = r.coutUsd;
      if (texteNonVide(r.sessionId)) m.sessionId = r.sessionId;
      if (texteNonVide(r.compte)) m.compte = r.compte;
      if (texteNonVide(r.dossierSessions)) m.dossierSessions = r.dossierSessions;
      const pieces = lirePieces(r.pieces);
      if (pieces.length > 0) m.pieces = pieces;
      if (typeof r.texte === "string") {
        if (etape === "recu") {
          m.demande = r.texte;
          m.demandeTronquee = r.tronque === true;
        } else if (etape === "termine") {
          m.reponse = r.texte;
          m.reponseTronquee = r.tronque === true;
        }
      }
      messages.set(cle, m);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  } finally {
    flux.destroy();
  }
  return { messages, lus, illisibles };
}

/**
 * Cherche dans l'historique, sans tenir compte de la casse ni des accents,
 * dans l'objet et les textes. Une entrée par message, du plus récemment REÇU
 * au plus ancien, 20 au plus. Lecture seule ; ne lève que sur une vraie panne
 * de lecture (l'outil la rend en `isError`).
 */
export async function chercherHistorique(chemin: string, p: ParametresRecherche = {}): Promise<ResultatRecherche> {
  let depuisMs: number | null = null;
  if (p.depuis !== undefined && p.depuis.trim() !== "") {
    depuisMs = Date.parse(p.depuis.trim());
    if (Number.isNaN(depuisMs)) return { ok: false, message: `« depuis » illisible : « ${p.depuis} » (attendu une date ISO, par exemple 2026-11-20)` };
  }
  const aiguille = fold((p.query ?? "").trim());
  const fil = p.fil?.trim() ?? "";
  const charge = await chargerMessages(chemin);
  if (charge === null) return { ok: true, messages: [], total: 0, lus: 0, illisibles: 0 };
  const correspond = [...charge.messages.values()]
    .filter((m) => depuisMs === null || Date.parse(m.recuLe) >= depuisMs)
    .filter((m) => fil === "" || m.fil === fil)
    .filter((m) => aiguille === "" || [m.objet, m.demande ?? "", m.reponse ?? "", ...textesPieces(m)].some((t) => fold(t).includes(aiguille)))
    .sort((a, b) => Date.parse(b.recuLe) - Date.parse(a.recuLe) || Date.parse(b.dernierLe) - Date.parse(a.dernierLe));
  return { ok: true, messages: correspond.slice(0, RESULTATS_MAX), total: correspond.length, lus: charge.lus, illisibles: charge.illisibles };
}

/** Nom et emplacement de chaque pièce : la recherche par nom de fichier (T-244). */
function textesPieces(m: MessageHistorique): string[] {
  return (m.pieces ?? []).flatMap((p) => [p.nom, p.chemin ?? ""]);
}

/** Extrait compact autour de la première occurrence (`aiguille` déjà repliée), ou `null`. */
function extrait(texte: string, aiguille: string): string | null {
  if (aiguille === "") return null;
  const replie = fold(texte);
  // `fold` peut changer la longueur (rare : décompositions) ; on borne par sécurité.
  const at = replie.indexOf(aiguille);
  if (at < 0) return null;
  const de = Math.max(0, at - RAYON_EXTRAIT);
  const a = Math.min(texte.length, at + aiguille.length + RAYON_EXTRAIT);
  const corps = texte.slice(de, a).replace(/\s+/g, " ").trim();
  return `${de > 0 ? "…" : ""}${corps}${a < texte.length ? "…" : ""}`;
}

function jour(iso: string): string {
  return iso.replace("T", " ").slice(0, 16);
}

/** Rendu texte pour l'outil MCP (le modèle lit ça tel quel). */
export function formaterRecherche(r: { messages: MessageHistorique[]; total: number; lus: number; illisibles: number }, query: string | undefined): string {
  const aiguille = fold((query ?? "").trim());
  if (r.messages.length === 0) {
    return r.lus === 0 ? "Aucun historique du veilleur sur ce poste (rien n'a encore été noté)." : `Aucun message de l'historique ne correspond (${r.lus} ligne(s) lue(s)).`;
  }
  const blocs = r.messages.map((m) => {
    const cout = m.coutUsd !== null ? ` · ${m.coutUsd.toFixed(2)} $` : "";
    const entete = `### ${jour(m.recuLe)} — fil ${m.fil} — de ${m.de} — ${m.etape} (${m.statut}, ${jour(m.dernierLe)})${cout}`;
    const lignes = [`objet : ${m.objet || "(vide)"}`, `id : ${m.id}`];
    if (m.sessionId) lignes.push(`session : ${m.sessionId}${m.compte ? ` (compte ${m.compte})` : ""}${m.dossierSessions ? ` — dossier de sessions : ${m.dossierSessions}` : ""}`);
    const dem = m.demande !== undefined ? extrait(m.demande, aiguille) : null;
    const rep = m.reponse !== undefined ? extrait(m.reponse, aiguille) : null;
    if (aiguille !== "" && dem === null && rep === null && m.demande === undefined && m.reponse === undefined) {
      lignes.push("(correspondance dans l'objet seul : textes absents)");
    }
    for (const p of m.pieces ?? []) lignes.push(`pièce : ${p.nom} → ${p.chemin ?? `refusée (${p.refus ?? "raison inconnue"})`}`);
    if (dem !== null) lignes.push(`  [demande${m.demandeTronquee ? ", tronquée" : ""}] ${dem}`);
    if (rep !== null) lignes.push(`  [réponse${m.reponseTronquee ? ", tronquée" : ""}] ${rep}`);
    return `${entete}\n${lignes.join("\n")}`;
  });
  const plus = r.total > r.messages.length ? ` (les ${r.messages.length} plus récents sur ${r.total})` : "";
  const abimees = r.illisibles > 0 ? `\n${r.illisibles} ligne(s) illisible(s) sautée(s).` : "";
  return `${r.messages.length} message(s)${plus}, du plus récent au plus ancien :\n\n${blocs.join("\n\n")}${abimees}`;
}
