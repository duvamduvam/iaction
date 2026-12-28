/**
 * T-236 — nouvelle tentative d'une étape du moteur neutre quand le flux est
 * coupé (ex. « terminated », levée par le client HTTP quand le serveur ferme la
 * connexion).
 *
 * Pourquoi rejouer est sûr : le moteur n'exécute les appels d'outils d'une étape
 * qu'APRÈS la fin de son flux (neutralAgent.ts accumule les `tool_calls`, puis
 * les exécute). Une coupure pendant la lecture arrive donc toujours avant tout
 * outil de CETTE étape : l'historique est intact, rien n'a eu d'effet de bord.
 * Les outils des étapes précédentes sont, eux, dans l'historique et ne sont
 * pas rejoués.
 *
 * Le texte déjà émis vers l'UI ne se retire pas (le chunk `text` est un delta
 * sans retour arrière) : une note visible sépare l'amorce coupée de la reprise.
 * Ce texte partiel n'entre pas dans l'historique, seule l'étape réussie y entre.
 */

import * as journal from "./journal.js";

/** Délais avant la 1re puis la 2e nouvelle tentative. */
export const DELAIS_REPRISE_MS: readonly number[] = [2000, 5000];

let delais: readonly number[] = DELAIS_REPRISE_MS;

/** Pour les tests seulement : remplace les délais (`null` = valeurs de production). */
export function reglerDelaisReprise(valeurs: readonly number[] | null): void {
  delais = valeurs ?? DELAIS_REPRISE_MS;
}

/** Ce que l'exception de lecture du flux a laissé comme trace. */
export interface Coupure {
  message: string;
  /** `err.cause` (code et/ou message), null si absente. */
  cause: string | null;
  /** Temps écoulé depuis le début du flux de l'étape. */
  ecouleMs: number;
}

/** `err.message` et `err.cause` (message/code) : la vraie raison est souvent dans la cause. */
export function decrireErreur(err: unknown, ecouleMs: number): Coupure {
  const message = err instanceof Error ? err.message : String(err);
  const brute = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
  let cause: string | null = null;
  if (brute instanceof Error) {
    const code = (brute as Error & { code?: unknown }).code;
    cause = [typeof code === "string" ? code : null, brute.message].filter(Boolean).join(" ") || null;
  } else if (brute !== undefined && brute !== null) {
    cause = String(brute);
  }
  return { message, cause, ecouleMs };
}

/** Message d'erreur du tour : la cause y figure (« terminated » seul ne dit rien). */
export function libelleCoupure(c: Coupure, tentatives: number): string {
  return (
    `erreur réseau: ${c.message}` +
    (c.cause ? ` (cause : ${c.cause})` : "") +
    (tentatives > 0 ? ` — après ${tentatives} nouvelle${tentatives > 1 ? "s" : ""} tentative${tentatives > 1 ? "s" : ""}` : "")
  );
}

/** Attente abandonnable : `false` si le signal d'arrêt est tombé avant le délai. */
function attendre(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const fin = () => {
      clearTimeout(minuteur);
      resolve(false);
    };
    const minuteur = setTimeout(() => {
      signal.removeEventListener("abort", fin);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", fin, { once: true });
  });
}

interface ResultatEtape {
  aborted: boolean;
  errorMessage?: string;
  text: string;
  coupure?: Coupure;
}

/**
 * Rejoue `tentative` tant qu'elle rend une coupure de flux, dans la limite des
 * délais. Chaque coupure et chaque nouvelle tentative est journalisée (warn).
 * Sans coupure, ou après la dernière tentative, le résultat est rendu tel
 * quel — avec la cause dans `errorMessage`.
 */
export async function avecReprise<T extends ResultatEtape>(
  tentative: () => Promise<T>,
  ctx: { id: string; etape: number; signal: AbortSignal; note: (texte: string) => void },
): Promise<T> {
  for (let n = 0; ; n++) {
    const res = await tentative();
    const c = res.coupure;
    if (!c || res.aborted) return res;
    const restant = n < delais.length;
    journal.warn("neutral", "flux de l'étape coupé", {
      reqId: ctx.id,
      fields: {
        message: c.message,
        cause: c.cause,
        etape: ctx.etape,
        ecouleMs: c.ecouleMs,
        tentative: n + 1,
        reprise: restant,
      },
    });
    if (!restant) return { ...res, errorMessage: libelleCoupure(c, n) };
    const total = delais.length;
    journal.warn("neutral", "nouvelle tentative de l'étape", {
      reqId: ctx.id,
      fields: { etape: ctx.etape, tentative: n + 1, sur: total, delaiMs: delais[n] },
    });
    ctx.note(`${res.text.length > 0 ? "\n\n" : ""}_[flux coupé, nouvelle tentative ${n + 1}/${total}]_\n\n`);
    if (!(await attendre(delais[n], ctx.signal))) return { ...res, aborted: true, errorMessage: undefined, coupure: undefined };
  }
}
