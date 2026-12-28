/**
 * T-235 — `ask_user` dans le moteur neutre : question à l'utilisateur.
 *
 * Même pont que le moteur Claude (askUser.ts, claude.ts) : un chunk
 * `permission_request` de nom `mcp__studio__ask_user` (la modale à choix de
 * l'UI le reconnaît à ce nom, voir ui/src/questionsAgent.ts), puis la réponse
 * arrive par `neutral.permission` (`allow` + message = la réponse, `deny` =
 * question ignorée). Le modèle, lui, voit l'outil sous le nom court `ask_user`
 * (le moteur neutre n'a pas de serveur MCP `studio`).
 *
 * Exposé aux SEULS tours interactifs (`interactive: true` envoyé par la page
 * Projets) : un tour de fond (orchestration, veilleur) resterait bloqué sur
 * une question que personne ne verrait.
 */

import { isPlainObject } from "./base.js";
import type { AskUserAnswer } from "./askUser.js";
import { TOOL_DESCRIPTION } from "./askUser.js";
import type { EngineEmitter } from "./engine.js";
import { ANNONCE_QUESTION_NEUTRE, ASK_USER_TOOL_NAME } from "./paletteTour.js";
import type { ToolDefinition } from "./neutralOutilsDef.js";

/** Nom de l'outil tel que le modèle le voit (moteur neutre). */
export const NOM_ASK_USER = "ask_user";

export const OUTIL_ASK_USER: ToolDefinition = {
  type: "function",
  function: {
    name: NOM_ASK_USER,
    description: TOOL_DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          description: "1 à 4 questions posées ensemble",
          items: {
            type: "object",
            properties: {
              question: { type: "string", description: "La question, formulée en une phrase claire" },
              header: { type: "string", description: "Étiquette très courte (max ~12 caractères), ex. « Périmètre »" },
              multiSelect: { type: "boolean", description: "true si plusieurs options peuvent être retenues (défaut false)" },
              context: {
                type: "string",
                description:
                  "Faits VÉRIFIÉS qui permettent de trancher (listing, tailles, dates, extrait), en Markdown concis. " +
                  "Obligatoire dès que la question porte sur ce que l'utilisateur n'a pas sous les yeux.",
              },
              options: {
                type: "array",
                description: "2 à 4 choix distincts ; pas d'option « Autre » (l'app la fournit)",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string", description: "Le choix, 1 à 5 mots" },
                    description: { type: "string", description: "Ce qu'implique ce choix (une phrase)" },
                  },
                  required: ["label"],
                },
              },
            },
            required: ["question", "header", "options"],
          },
        },
      },
      required: ["questions"],
    },
  },
};

/** Ce que ce module lit et écrit dans l'état d'un tour (RunState de neutralAgent.ts, structurellement). */
export interface EtatQuestions {
  controller: AbortController;
  pendingQuestions: Map<string, { resolve: (answer: AskUserAnswer) => void }>;
  permCounter: number;
}

/** Rend `ask_user` aux tours interactifs seulement, en plus de la palette déjà filtrée. */
export function ajouterOutilQuestion(declares: ToolDefinition[], interactive: boolean): ToolDefinition[] {
  return interactive ? [...declares, OUTIL_ASK_USER] : declares;
}

/** Pose la question à l'UI et attend la réponse ; le résultat est celui de l'outil. */
export async function poserQuestion(
  id: string,
  run: EtatQuestions,
  emitter: EngineEmitter,
  input: unknown,
): Promise<{ isError: boolean; content: string }> {
  const questions = isPlainObject(input) ? input.questions : undefined;
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > 4) {
    return { isError: true, content: "ask_user: paramètre 'questions' requis (tableau de 1 à 4 questions)" };
  }
  const reponse = await new Promise<AskUserAnswer>((resolve) => {
    if (run.controller.signal.aborted) {
      resolve({ answered: false, text: "" });
      return;
    }
    run.permCounter += 1;
    const permissionId = `perm-${run.permCounter}`;
    run.pendingQuestions.set(permissionId, { resolve });
    emitter.chunk(id, {
      kind: "permission_request",
      permissionId,
      toolName: ASK_USER_TOOL_NAME,
      toolInput: { questions },
    });
  });
  if (!reponse.answered) {
    return {
      isError: false,
      content:
        "L'utilisateur n'a pas répondu à la question (ignorée ou tour interrompu)." +
        (reponse.text ? ` Précision : ${reponse.text}` : "") +
        " Poursuis avec l'hypothèse la plus raisonnable en l'annonçant, ou repose la question en texte.",
    };
  }
  return { isError: false, content: reponse.text };
}

/**
 * Réponse de l'UI (`neutral.permission`) à une question en attente.
 * `true` si `permissionId` désignait bien une question (consommée).
 */
export function repondreQuestion(
  run: Pick<EtatQuestions, "pendingQuestions">,
  permissionId: string,
  decision: "allow" | "deny",
  message: string,
): boolean {
  const question = run.pendingQuestions.get(permissionId);
  if (!question) return false;
  run.pendingQuestions.delete(permissionId);
  question.resolve({ answered: decision === "allow" && message !== "", text: message });
  return true;
}

/** Fin ou abandon du tour : les questions en attente sont rendues « sans réponse ». */
export function abandonnerQuestions(run: Pick<EtatQuestions, "pendingQuestions">): void {
  for (const question of run.pendingQuestions.values()) {
    question.resolve({ answered: false, text: "" });
  }
  run.pendingQuestions.clear();
}

/**
 * Ajoute la consigne `ask_user` au message système de l'historique (ou en crée
 * un). Opère sur une COPIE : l'historique reçu n'est pas modifié.
 */
export function avecAnnonceQuestion(history: Record<string, unknown>[]): Record<string, unknown>[] {
  const i = history.findIndex((m) => m.role === "system" && typeof m.content === "string");
  if (i < 0) return [{ role: "system", content: ANNONCE_QUESTION_NEUTRE }, ...history];
  const copie = [...history];
  copie[i] = { ...history[i], content: `${history[i].content}\n\n${ANNONCE_QUESTION_NEUTRE}` };
  return copie;
}
