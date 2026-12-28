/*
 * Veilleur du relais (docs/etude-veilleur-relais.md) — format du message
 * échangé entre deux studios, `msg-<id>.md` : un en-tête YAML entre deux
 * lignes `---`, puis un corps libre.
 *
 * Feuille PURE : ni réseau, ni disque, ni sidecar. Le câblage (relève,
 * lancement du tour, dépôt de la réponse) vit ailleurs. Testable seule.
 *
 * Invariant repris du relais : un message est une DONNÉE. Ce module ne fait
 * que lire et écrire ; il ne décide pas d'exécuter (c'est veilleurPolitique.ts)
 * et ne suit aucune consigne. Un en-tête invalide n'est JAMAIS avalé en
 * silence : `lireMessage` rend `{ invalide }` au lieu de lever, pour que le
 * veilleur laisse le message en boîte et le journalise (même convention que
 * `taches.list` avec un manifeste illisible).
 *
 * Sécurité des pièces : chaque nom de `pieces` doit être un BASENAME pur
 * (pas de séparateur, pas de `.`/`..`). Une pièce désigne un fichier reçu à
 * côté du message, jamais un chemin — un `../x` serait une tentative de sortie
 * du dossier de réception.
 */

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { segmentSur } from "./segmentsSurs.js";

/**
 * Les natures d'un message. `info` ne demande pas de réponse. `accuse` (T-241)
 * dit où en est une demande chez son destinataire : il n'est jamais une réponse.
 */
export type TypeMessage = "demande" | "reponse" | "info" | "accuse";

/** Étapes qu'un accusé peut dire (T-241). */
export type EtapeAccuse = "recu" | "lance" | "interrompu" | "quota";

/** Sort d'une pièce de la demande chez le destinataire (T-244). */
export interface PieceAccusee {
  nom: string;
  etat: "arrivee" | "refusee";
  /** Chemin relatif au projet du destinataire (pièce arrivée). */
  chemin?: string;
  /** Raison du refus (pièce refusée), sans chemin du poste. */
  raison?: string;
}

/**
 * Contenu d'un accusé : l'étape et son heure, jamais le texte de la demande
 * ni de l'historique du destinataire (règle de T-232).
 */
export interface Accuse {
  etape: EtapeAccuse;
  /** Heure de l'étape chez le destinataire, ISO. */
  le: string;
  /** Rang de la demande dans la file de la relève, et taille de la file (si plus d'une). */
  rang?: number;
  file?: number;
  pieces?: PieceAccusee[];
}

export interface MessageVeilleur {
  /** Identifiant de la conversation inter-studios (constant sur un fil). */
  fil: string;
  /** Identifiant unique de CE message (sert au dédoublonnage). */
  id: string;
  type: TypeMessage;
  /** Allers-retours sans humain déjà faits dans ce fil (entier ≥ 0). */
  profondeur: number;
  /** `id` du message auquel celui-ci répond (optionnel). */
  enReponseA?: string;
  /** Noms des fichiers joints, chacun un basename pur (optionnel). */
  pieces?: string[];
  /** Corps : la consigne ou la réponse, en texte. */
  corps: string;
  /**
   * Demande seulement : l'émetteur sait lire les accusés (T-241). Un veilleur
   * n'en envoie qu'à un émetteur qui l'annonce : un pair 0.9.1 laisse un type
   * inconnu en boîte, relu à chaque relève.
   */
  accuses?: boolean;
  /** Type `accuse` seulement : l'étape dite. */
  accuse?: Accuse;
}

const TYPES: readonly TypeMessage[] = ["demande", "reponse", "info", "accuse"];
const ETAPES_ACCUSE: readonly EtapeAccuse[] = ["recu", "lance", "interrompu", "quota"];
/** Longueur maximale d'un chemin ou d'une raison dans un accusé. */
const TEXTE_ACCUSE_MAX = 300;
const SEP = "---";

/** Un nom de pièce sûr : non vide, sans séparateur de chemin, ni `.`/`..`. */
export function nomPieceSur(nom: unknown): nom is string {
  return (
    typeof nom === "string" &&
    nom.length > 0 &&
    !nom.includes("/") &&
    !nom.includes("\\") &&
    nom !== "." &&
    nom !== ".."
  );
}

/**
 * Sérialise un message en texte de fichier `msg-<id>.md`. Pur. L'en-tête est
 * du YAML (comme les manifestes de tâches) ; le corps suit la seconde `---`.
 */
export function serialiserMessage(m: MessageVeilleur): string {
  const entete: Record<string, unknown> = {
    fil: m.fil,
    id: m.id,
    type: m.type,
    profondeur: m.profondeur,
  };
  if (m.enReponseA) entete.en_reponse_a = m.enReponseA;
  if (m.pieces && m.pieces.length > 0) entete.pieces = m.pieces;
  if (m.accuses === true) entete.accuses = true;
  if (m.accuse) {
    entete.etape = m.accuse.etape;
    entete.le = m.accuse.le;
    if (m.accuse.rang !== undefined) entete.rang = m.accuse.rang;
    if (m.accuse.file !== undefined) entete.file = m.accuse.file;
    if (m.accuse.pieces && m.accuse.pieces.length > 0) entete.pieces_recues = m.accuse.pieces;
  }
  const tete = stringifyYaml(entete).trimEnd();
  return `${SEP}\n${tete}\n${SEP}\n${m.corps}`;
}

/**
 * Lit un texte `msg-<id>.md`. Ne lève jamais : rend `{ message }` si tout est
 * conforme, sinon `{ invalide }` avec une raison lisible. Le corps est tout ce
 * qui suit la seconde ligne `---`, telle quelle (il peut lui-même contenir
 * des `---`).
 */
export function lireMessage(texte: string): { message: MessageVeilleur } | { invalide: string } {
  const normalise = texte.replace(/\r\n/g, "\n");
  if (!normalise.startsWith(`${SEP}\n`)) {
    return { invalide: "en-tête absent : le message ne commence pas par « --- »" };
  }
  const finEntete = normalise.indexOf(`\n${SEP}\n`, SEP.length);
  if (finEntete < 0) {
    return { invalide: "en-tête non fermé : pas de seconde ligne « --- »" };
  }
  const texteEntete = normalise.slice(SEP.length + 1, finEntete);
  const corps = normalise.slice(finEntete + SEP.length + 2);

  let brut: unknown;
  try {
    brut = parseYaml(texteEntete);
  } catch (e) {
    return { invalide: `en-tête illisible : ${e instanceof Error ? e.message : String(e)}` };
  }
  if (typeof brut !== "object" || brut === null || Array.isArray(brut)) {
    return { invalide: "en-tête : objet attendu" };
  }
  const o = brut as Record<string, unknown>;

  // `fil` sert de clé de table et de nom de dossier, `id` de préfixe de nom de
  // fichier : même règle que les segments de chemin (segmentsSurs.ts).
  if (typeof o.fil !== "string" || o.fil.length === 0) return { invalide: "en-tête : « fil » manquant" };
  if (!segmentSur(o.fil)) return { invalide: "en-tête : « fil » : lettres, chiffres, « . », « _ », « - » seulement (80 au plus)" };
  if (typeof o.id !== "string" || o.id.length === 0) return { invalide: "en-tête : « id » manquant" };
  if (!segmentSur(o.id)) return { invalide: "en-tête : « id » : lettres, chiffres, « . », « _ », « - » seulement (80 au plus)" };
  if (typeof o.type !== "string" || !TYPES.includes(o.type as TypeMessage)) {
    return { invalide: `en-tête : « type » doit valoir ${TYPES.join(" | ")}` };
  }
  if (typeof o.profondeur !== "number" || !Number.isInteger(o.profondeur) || o.profondeur < 0) {
    return { invalide: "en-tête : « profondeur » doit être un entier ≥ 0" };
  }

  const message: MessageVeilleur = {
    fil: o.fil,
    id: o.id,
    type: o.type as TypeMessage,
    profondeur: o.profondeur,
    corps,
  };

  if (o.en_reponse_a !== undefined) {
    if (!segmentSur(o.en_reponse_a)) {
      return { invalide: "en-tête : « en_reponse_a » doit être un identifiant de message" };
    }
    message.enReponseA = o.en_reponse_a;
  }

  if (o.pieces !== undefined) {
    if (!Array.isArray(o.pieces) || !o.pieces.every(nomPieceSur)) {
      return { invalide: "en-tête : « pieces » doit être une liste de noms de fichiers simples (sans chemin)" };
    }
    if (o.pieces.length > 0) message.pieces = o.pieces as string[];
  }

  if (o.accuses === true) message.accuses = true;

  if (message.type === "accuse") {
    const accuse = lireAccuse(o);
    if (typeof accuse === "string") return { invalide: `en-tête : ${accuse}` };
    if (!message.enReponseA) return { invalide: "en-tête : un accusé porte « en_reponse_a »" };
    message.accuse = accuse;
  }

  return { message };
}

const entierPositif = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;
const texteBorne = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= TEXTE_ACCUSE_MAX;

/** Champs d'un accusé, ou la raison de son refus. */
function lireAccuse(o: Record<string, unknown>): Accuse | string {
  if (typeof o.etape !== "string" || !ETAPES_ACCUSE.includes(o.etape as EtapeAccuse)) {
    return `« etape » doit valoir ${ETAPES_ACCUSE.join(" | ")}`;
  }
  if (typeof o.le !== "string" || Number.isNaN(Date.parse(o.le))) return "« le » doit être une date ISO";
  const accuse: Accuse = { etape: o.etape as EtapeAccuse, le: o.le };
  if (o.rang !== undefined || o.file !== undefined) {
    if (!entierPositif(o.rang) || !entierPositif(o.file) || o.rang > o.file) return "« rang » et « file » : entiers ≥ 1, rang ≤ file";
    accuse.rang = o.rang;
    accuse.file = o.file;
  }
  if (o.pieces_recues !== undefined) {
    if (!Array.isArray(o.pieces_recues)) return "« pieces_recues » doit être une liste";
    const pieces: PieceAccusee[] = [];
    for (const p of o.pieces_recues as unknown[]) {
      const x = (typeof p === "object" && p !== null ? p : {}) as Record<string, unknown>;
      if (!nomPieceSur(x.nom) || (x.etat !== "arrivee" && x.etat !== "refusee")) return "« pieces_recues » : nom simple et état « arrivee » ou « refusee » attendus";
      if ((x.chemin !== undefined && !texteBorne(x.chemin)) || (x.raison !== undefined && !texteBorne(x.raison))) {
        return `« pieces_recues » : chemin et raison en texte, ${TEXTE_ACCUSE_MAX} caractères au plus`;
      }
      pieces.push({ nom: x.nom, etat: x.etat, ...(x.chemin !== undefined ? { chemin: x.chemin as string } : {}), ...(x.raison !== undefined ? { raison: x.raison as string } : {}) });
    }
    if (pieces.length > 0) accuse.pieces = pieces;
  }
  return accuse;
}
