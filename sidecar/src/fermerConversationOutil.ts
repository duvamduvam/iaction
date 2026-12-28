/**
 * L'agent ferme lui-même l'onglet de sa conversation (T-231) — outil MCP
 * `mcp__studio__fermer_conversation`, servi par le serveur in-process `studio`
 * (voir askUser.ts, `buildStudioMcpServer`), consommé par claude.ts.
 *
 * Même patron que `compacter` (compacterOutil.ts). L'outil ne ferme RIEN dans
 * le tour : il émet le chunk `fermeture_demandee` ; l'UI note la demande sur la
 * conversation et ferme l'onglet quand le tour a rendu la main et que sa file
 * est vide (ui/src/fermetureDemandee.ts). Fermer un onglet n'a rien de
 * destructif — la conversation reste dans le panneau « Sessions » — d'où
 * l'absence de modale.
 *
 * Périmètre : tours `interactive` (page Projets), jamais en chat pur, et exposé
 * même quand le modèle est verrouillé (`modeleVerrouille`) — comme `compacter`.
 */

import * as journal from "./journal.js";
import type { SdkTool } from "./changerModele.js";

/** Nom complet côté SDK : `mcp__<serveur>__<outil>`. */
export const FERMER_CONVERSATION_TOOL_NAME = "mcp__studio__fermer_conversation";

/** Ce que l'outil fait de l'extérieur — fourni par claude.ts. */
export interface PontFermerConversation {
  /** Émet le chunk `fermeture_demandee` vers l'UI. */
  emettre: (raison: string) => void;
  /** Pour le journal. */
  sessionId: () => string | null;
}

/** Ce que le modèle lit après l'appel. */
export const REPONSE_FERMER_CONVERSATION =
  "Fermeture programmée : l'onglet de cette conversation se fermera dès la fin de ce tour (elle reste retrouvable dans Sessions). Termine ton tour par une phrase courte, sans autre action.";

/** Cœur de l'outil, testable sans SDK : émet, journalise, répond. */
export function executerFermerConversation(args: { raison: string }, pont: PontFermerConversation): string {
  pont.emettre(args.raison);
  journal.info("claude", "fermeture de conversation demandée par l'agent", {
    fields: { sessionId: pont.sessionId(), raison: args.raison },
  });
  return REPONSE_FERMER_CONVERSATION;
}

const DESCRIPTION = [
  "Ferme l'onglet de cette conversation à la fin du tour en cours (elle reste",
  "retrouvable dans Sessions).",
  "À appeler UNIQUEMENT quand l'utilisateur demande explicitement de fermer la",
  "conversation ou l'onglet, jamais de ta propre initiative.",
  "Après l'appel, termine ton tour.",
].join(" ");

/** Sous-ensemble de zod/v4 utilisé pour le schéma d'entrée. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Zod = any;

/** Construit l'outil MCP. Même patron que `creerOutilCompacter`. */
export function creerOutilFermerConversation(sdk: SdkTool, z: Zod, pont: PontFermerConversation): unknown {
  return sdk.tool(
    "fermer_conversation",
    DESCRIPTION,
    {
      raison: z.string().min(1).describe("Une phrase : pourquoi fermer, affichée à l'utilisateur"),
    } as never,
    (async (args: { raison: string }) => ({
      content: [{ type: "text" as const, text: executerFermerConversation(args, pont) }],
    })) as never,
  );
}
