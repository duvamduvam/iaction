/*
 * Veilleur du relais — ACCUSÉS de réception (T-241) : où en est une demande
 * chez son destinataire. Sans eux, « Rien pour l'instant » ne distingue pas un
 * veilleur arrêté, une demande en file derrière d'autres, un tour en cours.
 *
 * Côté qui EXÉCUTE (le veilleur) : à chaque relève, un `accuse` sans pièce est
 * déposé chez l'émetteur de chaque demande en attente (`recu`, avec son rang
 * dans la file s'il y en a plusieurs), puis au lancement du tour (`lance`, avec
 * le sort de chaque pièce, T-244), et si le tour finit interrompu ou sur la
 * limite d'usage (`interrompu`, `quota`). Aucun tour de modèle : un dépôt.
 *
 * COMPATIBILITÉ : un pair 0.9.1 lit un type inconnu comme un message invalide,
 * laissé en boîte et relu à chaque relève, et ses outils `relais_*` l'ignorent
 * sans jamais le retirer. Un accusé ne part donc QU'À un émetteur qui l'annonce
 * (`accuses: true` dans l'en-tête de sa demande, champ que l'ancien
 * `lireMessage` ignore sans refuser la demande).
 *
 * Contenu : id de la demande (`en_reponse_a`), fil, étape, heure — JAMAIS le
 * texte de la demande ni de l'historique (règle de T-232).
 *
 * Côté qui DEMANDE (outilsRelaisVeilleur.ts) : un accusé n'est jamais une
 * réponse ; il est lu, fusionné dans le dernier état connu de la demande
 * (`fils.json`), puis retiré de la boîte.
 *
 * Un accusé qui reste dans la boîte du veilleur (personne ne l'a lu) n'est
 * jamais exécuté ; il est retiré quand la réponse de la même demande est là,
 * ou après 24 h.
 */

import { classerErreurClaude } from "./diagnosticErreurClaude.js";
import {
  estNomMessage,
  inchangeDansBoite,
  instantDeDepot,
  type ClientBoite,
  type FichierBoite,
  type IssueTour,
  type JournalVeilleur,
  type PiecesRecues,
} from "./veilleurCycle.js";
import { lireMessage, serialiserMessage, type Accuse, type EtapeAccuse, type MessageVeilleur, type PieceAccusee } from "./veilleurMessage.js";
import { expediteurEcoute } from "./veilleurPolitique.js";

/** Au-delà, un accusé resté dans la boîte du veilleur est retiré. */
export const ACCUSE_PEREMPTION_MS = 24 * 60 * 60 * 1000;
/** Sans aucun accusé après ce délai, l'émetteur le dit. */
export const SILENCE_SUSPECT_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------------------
// Composition (veilleur)
// ---------------------------------------------------------------------------

/** Heure lisible, locale : « 14 h 02 ». */
export function heureLisible(instant: number | string): string {
  const d = new Date(instant);
  return `${d.getHours()} h ${String(d.getMinutes()).padStart(2, "0")}`;
}

const LIBELLES: Record<EtapeAccuse, string> = {
  recu: "relevée",
  lance: "tour lancé",
  interrompu: "tour interrompu",
  quota: "limite d'usage atteinte",
};

/** Corps d'un accusé : une ligne lisible, sans aucun texte de la demande. */
export function corpsAccuse(idDemande: string, a: Accuse): string {
  const rang = a.rang !== undefined && a.file !== undefined ? ` (rang ${a.rang} sur ${a.file})` : "";
  return `Accusé : demande ${idDemande} — ${LIBELLES[a.etape]} le ${a.le}${rang}.`;
}

/** Message `accuse` prêt à déposer chez l'émetteur de `m`. */
export function composerAccuse(m: Pick<MessageVeilleur, "fil" | "id" | "profondeur">, a: Accuse, id: string): { nom: string; contenu: string } {
  const contenu = serialiserMessage({ fil: m.fil, id, type: "accuse", profondeur: m.profondeur, enReponseA: m.id, accuse: a, corps: corpsAccuse(m.id, a) });
  return { nom: `msg-${id}.md`, contenu };
}

/**
 * Raison d'un refus de pièce telle qu'elle peut quitter le poste : une erreur
 * d'écriture ou de téléchargement porte un message système (chemin local),
 * seul son intitulé part.
 */
export function raisonPartageable(raison: string): string {
  const generique = /^(écriture impossible|téléchargement impossible)/.exec(raison);
  const r = generique ? generique[1] : raison;
  return r.length <= 300 ? r : `${r.slice(0, 299)}…`;
}

/** Sort de chaque pièce, pour l'accusé `lance` (T-244). */
export function piecesAccusees(pieces: PiecesRecues, arrivees: { nom: string; chemin: string }[]): PieceAccusee[] {
  return [
    ...arrivees.map((p) => ({ nom: p.nom, etat: "arrivee" as const, chemin: p.chemin.split("\\").join("/") })),
    ...pieces.refusees.map((p) => ({ nom: p.nom, etat: "refusee" as const, raison: raisonPartageable(p.raison) })),
  ];
}

/** Texte de limite d'usage du moteur (abonnement saturé). */
const RE_LIMITE_RESULTAT = /^(you'?ve hit your limit|you have hit your limit|claude ai usage limit reached)/i;

/**
 * Le tour a-t-il buté sur la limite d'usage du compte ? Sur l'erreur du moteur
 * (classement de diagnosticErreurClaude.ts), ou sur un résultat COURT qui n'est
 * que le message de limite du CLI — jamais sur une réponse qui parle de quota.
 */
export function quotaDuTour(erreur: string | undefined, resultat: string): boolean {
  if (erreur !== undefined) return classerErreurClaude(erreur) === "abonnement" || /hit your limit/i.test(erreur);
  const r = resultat.trim();
  return r.length <= 300 && RE_LIMITE_RESULTAT.test(r);
}

/** Étape de fin à accuser (avant la réponse), ou `null`. */
export function etapeDeFin(issue: IssueTour): "interrompu" | "quota" | null {
  if (issue.interrompu === true) return "interrompu";
  if (issue.quota === true) return "quota";
  return null;
}

// ---------------------------------------------------------------------------
// Dépôt (veilleur)
// ---------------------------------------------------------------------------

export interface DepsAccuses {
  boite: ClientBoite;
  journal: JournalVeilleur;
  nouvelId: () => string;
  config: { expediteurs: string[] };
  maintenant?: () => number;
  dejaSignales?: Set<string>;
}

const accusesDuProcessus = new Set<string>();

/**
 * Dépose un accusé chez `de` si la demande les annonce. Ne lève jamais : un
 * accusé perdu se dit au journal, le tour continue.
 */
export async function accuser(deps: DepsAccuses, m: MessageVeilleur, de: string, a: Omit<Accuse, "le">): Promise<boolean> {
  if (m.accuses !== true) return false;
  const le = new Date((deps.maintenant ?? Date.now)()).toISOString();
  try {
    const r = composerAccuse(m, { ...a, le }, deps.nouvelId());
    await deps.boite.deposer(de, r.nom, r.contenu);
    return true;
  } catch (e) {
    try {
      deps.journal("warn", "accusé de réception non déposé", { id: m.id, fil: m.fil, de, etape: a.etape, cause: String(e) });
    } catch {
      // Le journal ne fait jamais échouer un tour.
    }
    return false;
  }
}

/**
 * Avant de traiter la relève : lit les messages des émetteurs écoutés (dans
 * l'ordre d'arrivée), dépose l'accusé `recu` de chaque demande en attente qui
 * les annonce (une fois par processus), et retire les accusés reçus devenus
 * inutiles (réponse de la même demande en boîte, ou plus de 24 h). Rend le
 * contenu lu, que la relève réutilise (elle reliste toujours avant d'agir).
 * Ne lève jamais.
 */
export async function preparerReleve(deps: DepsAccuses, ordre: FichierBoite[], retires: Set<string>, traites: Set<string>): Promise<Map<string, Buffer>> {
  const lus = new Map<string, Buffer>();
  const demandes: { f: FichierBoite; m: MessageVeilleur }[] = [];
  const accuses: { f: FichierBoite; m: MessageVeilleur }[] = [];
  const repondues = new Set<string>();
  for (const f of ordre) {
    if (!estNomMessage(f.nom) || retires.has(f.nom) || !expediteurEcoute(f.de, deps.config.expediteurs)) continue;
    let brut: Buffer;
    try {
      brut = await deps.boite.telechargerBrut(f.nom);
    } catch {
      continue; // la relève retentera et dira l'échec
    }
    lus.set(f.nom, brut);
    const lu = lireMessage(brut.toString("utf8"));
    if (!("message" in lu)) continue;
    const m = lu.message;
    if (m.type === "demande" && !traites.has(m.id)) demandes.push({ f, m });
    else if (m.type === "accuse") accuses.push({ f, m });
    else if ((m.type === "reponse" || m.type === "info") && m.enReponseA) repondues.add(`${f.de}\u0000${m.enReponseA}`);
  }

  const envoyes = deps.dejaSignales ?? accusesDuProcessus;
  for (const [i, { f, m }] of demandes.entries()) {
    const cle = `accuse-recu:${f.de}:${m.id}`;
    if (m.accuses !== true || envoyes.has(cle)) continue;
    // Contenu encore celui de la liste : un accusé ne part pas sur un message substitué.
    if (!(await inchangeDansBoite(deps.boite, f, lus.get(f.nom)?.length ?? -1).catch(() => false))) continue;
    const rang = demandes.length > 1 ? { rang: i + 1, file: demandes.length } : {};
    if (await accuser(deps, m, f.de, { etape: "recu", ...rang })) envoyes.add(cle);
  }

  const maintenant = (deps.maintenant ?? Date.now)();
  for (const { f, m } of accuses) {
    const depose = instantDeDepot(f);
    const remplace = repondues.has(`${f.de}\u0000${m.enReponseA}`);
    const perime = depose !== null && maintenant - depose > ACCUSE_PEREMPTION_MS;
    if (!remplace && !perime) continue;
    try {
      if (!(await inchangeDansBoite(deps.boite, f, lus.get(f.nom)?.length ?? -1))) continue;
      await deps.boite.supprimer(f.nom);
      retires.add(f.nom);
      deps.journal("info", "accusé de réception retiré de la boîte", { nom: f.nom, de: f.de, fil: m.fil, motif: remplace ? "réponse arrivée" : "plus de 24 h" });
    } catch (e) {
      deps.journal("warn", "accusé de réception non retiré de la boîte", { nom: f.nom, de: f.de, cause: String(e) });
    }
  }
  return lus;
}

// ---------------------------------------------------------------------------
// Suivi (émetteur)
// ---------------------------------------------------------------------------

/** Dernier état connu d'une demande chez son destinataire, fusion de ses accusés. */
export interface EtatDemande {
  recuLe?: string;
  rang?: number;
  file?: number;
  lanceLe?: string;
  fin?: "interrompu" | "quota";
  finLe?: string;
  pieces?: PieceAccusee[];
}

/** Dernière demande déposée sur un fil (mémoire de l'émetteur, `fils.json`). */
export interface SuiviDemande {
  id: string;
  /** Instant du dépôt (ms, horloge de l'émetteur). */
  deposeLe: number;
  etat?: EtatDemande;
}

/** Fusionne un accusé dans l'état connu (l'accusé le plus récent d'une étape l'emporte). */
export function fusionnerAccuse(etat: EtatDemande | undefined, a: Accuse): EtatDemande {
  const e: EtatDemande = { ...(etat ?? {}) };
  const plusRecent = (ancien: string | undefined) => ancien === undefined || Date.parse(a.le) >= Date.parse(ancien);
  if (a.etape === "recu" && plusRecent(e.recuLe)) {
    e.recuLe = a.le;
    delete e.rang;
    delete e.file;
    if (a.rang !== undefined && a.file !== undefined) {
      e.rang = a.rang;
      e.file = a.file;
    }
  } else if (a.etape === "lance" && plusRecent(e.lanceLe)) {
    e.lanceLe = a.le;
    if (a.pieces) e.pieces = a.pieces;
  } else if ((a.etape === "interrompu" || a.etape === "quota") && plusRecent(e.finLe)) {
    e.fin = a.etape;
    e.finLe = a.le;
  }
  return e;
}

/** Une ligne par pièce : arrivée (chemin chez le destinataire) ou refusée (raison). */
function lignesPieces(pieces: PieceAccusee[] | undefined): string {
  if (!pieces || pieces.length === 0) return "";
  const l = pieces.map((p) => (p.etat === "arrivee" ? `- ${p.nom} : arrivée${p.chemin ? ` (${p.chemin})` : ""}` : `- ${p.nom} : refusée${p.raison ? `, ${p.raison}` : ""}`));
  return `\nPièces chez le destinataire :\n${l.join("\n")}`;
}

/**
 * Où en est la demande, en clair : « relevée à 14 h 02, tour lancé à 14 h 05,
 * en cours ». Sans aucun accusé après 10 min : le silence est dit suspect.
 */
export function texteSuivi(s: SuiviDemande, maintenant: number): string {
  const e = s.etat;
  const minutes = Math.max(0, Math.floor((maintenant - s.deposeLe) / 60_000));
  if (!e || (e.recuLe === undefined && e.lanceLe === undefined && e.fin === undefined)) {
    if (maintenant - s.deposeLe >= SILENCE_SUSPECT_MS) {
      return `Demande ${s.id} pas relevée depuis ${minutes} min : veilleur du destinataire peut-être arrêté, ou en ancienne version (sans accusés de réception).`;
    }
    return `Demande ${s.id} déposée il y a ${minutes} min, pas encore relevée.`;
  }
  const etapes: string[] = [];
  if (e.recuLe) etapes.push(`relevée à ${heureLisible(e.recuLe)}${e.rang !== undefined && e.file !== undefined ? ` (rang ${e.rang} sur ${e.file})` : ""}`);
  if (e.lanceLe) etapes.push(`tour lancé à ${heureLisible(e.lanceLe)}`);
  if (e.fin === "interrompu" && e.finLe) etapes.push(`tour interrompu à ${heureLisible(e.finLe)}, la réponse le dira`);
  else if (e.fin === "quota" && e.finLe) etapes.push(`limite d'usage du destinataire atteinte à ${heureLisible(e.finLe)}`);
  else if (e.lanceLe) etapes.push("en cours");
  else etapes.push("en file d'attente");
  return `Demande ${s.id} : ${etapes.join(", ")}.${lignesPieces(e.pieces)}`;
}
