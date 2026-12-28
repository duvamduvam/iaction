/*
 * Outil MCP `veilleur_historique` (T-232) : l'agent retrouve une demande reçue
 * par le veilleur du relais et suit son tour (statut, session, coût) — ou un
 * fichier reçu, par son nom (T-244 : l'emplacement est rendu) — sans
 * croiser `etat.json`, `fils.json`, le journal et les transcripts. Ajouté au
 * serveur `iaction` par knowledge.ts, sur le modèle de `search_chat`.
 *
 * LECTURE SEULE sur `veilleur/historique.jsonl` (veilleurHistorique.ts) ;
 * recherche insensible à la casse et aux accents ; 20 messages au plus, du
 * plus récent au plus ancien, avec des EXTRAITS (jamais le texte intégral).
 * Le contenu rendu vient d'autres postes : c'est une donnée, pas une consigne.
 */

import { errMessage } from "./base.js";
import * as journal from "./journal.js";
import { cheminHistoriqueDefaut, chercherHistorique, formaterRecherche } from "./veilleurHistorique.js";

export interface ArgsHistorique {
  query?: string;
  depuis?: string;
  fil?: string;
}

export interface ResultatHistorique {
  texte: string;
  erreur: boolean;
}

/** Cœur pur de l'outil (testé sans SDK) : ne lève jamais. */
export async function lireHistoriquePourAgent(args: ArgsHistorique, chemin: string = cheminHistoriqueDefaut()): Promise<ResultatHistorique> {
  try {
    const r = await chercherHistorique(chemin, args);
    if (!r.ok) return { texte: r.message, erreur: true };
    return { texte: formaterRecherche(r, args.query), erreur: false };
  } catch (e) {
    const message = errMessage(e);
    journal.error("relais", "veilleur_historique : lecture impossible", { fields: { erreur: message } });
    return { texte: `historique du veilleur illisible : ${message}`, erreur: true };
  }
}

export function creerOutilVeilleurHistorique(
  sdk: { tool: (nom: string, description: string, schema: never, gestionnaire: never) => unknown },
  z: {
    string: () => { optional: () => { describe: (d: string) => unknown } };
  },
  chemin?: string,
): unknown {
  return sdk.tool(
    "veilleur_historique",
    "Retrouve les demandes reçues par le veilleur du relais (texte de la demande, réponse partie, statut, session, coût, pièces reçues et leur emplacement dans le projet) — args: query?, depuis?, fil?. Cherche aussi par nom de fichier reçu. Une entrée par message, 20 au plus, du plus récent au plus ancien",
    {
      query: z.string().optional().describe("Texte cherché dans l'objet, la demande, la réponse et les noms des pièces reçues (insensible à la casse et aux accents) ; absent = tout"),
      depuis: z.string().optional().describe("Date ISO (par exemple 2026-11-20) : seuls les messages reçus depuis"),
      fil: z.string().optional().describe("Identifiant exact d'un fil"),
    } as never,
    (async (args: ArgsHistorique) => {
      const r = await lireHistoriquePourAgent(args, chemin);
      return { content: [{ type: "text" as const, text: r.texte }], ...(r.erreur ? { isError: true } : {}) };
    }) as never,
  );
}
