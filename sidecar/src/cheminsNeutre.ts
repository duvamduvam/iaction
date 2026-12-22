/*
 * Garde anti-traversée des outils de fichiers du moteur neutre (neutralAgent.ts).
 */

import os from "node:os";
import path from "node:path";

/**
 * Résout `rawPath` relativement à `cwd` et vérifie que le résultat reste dans
 * `cwd` (égalité stricte pour "."/racine, ou préfixe `cwd + sep` sinon).
 * Ne lève jamais : renvoie une erreur explicite consommée comme tool_result.
 */
export function resolveSafePath(
  cwd: string,
  rawPath: string,
  libre = false,
): { ok: true; abs: string } | { ok: false; message: string } {
  const cwdAbs = path.resolve(cwd);
  // T-234 — en mode Autonome (`libre`), `bash` écrit déjà partout : la garde ne
  // protégeait rien et faisait perdre des étapes. `~` est développé.
  const brut = libre && (rawPath === "~" || rawPath.startsWith("~/"))
    ? path.join(os.homedir(), rawPath.slice(1))
    : rawPath;
  const abs = path.resolve(cwdAbs, brut);
  if (libre || abs === cwdAbs || abs.startsWith(cwdAbs + path.sep)) {
    return { ok: true, abs };
  }
  return { ok: false, message: `chemin hors du répertoire de travail: ${rawPath}` };
}
