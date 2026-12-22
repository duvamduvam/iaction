/*
 * T-237 §9.2 — écriture des variables de thème sur `:root`, et retrait.
 *
 * Couche mince, sans décision : les valeurs viennent de fondsPalette.ts. Elle
 * porte deux garanties :
 *  - une variable `--status-*` est REFUSÉE ici même si une palette la produisait
 *    un jour (critère 9) ;
 *  - tout ce qui a été posé est retiré par `appliquerVariables(…, null)` : le
 *    thème d'origine de theme.css revient exactement, puisqu'on n'a jamais
 *    modifié theme.css, seulement posé des surcharges en ligne (critère 10).
 */

/** Ce dont on a besoin de `CSSStyleDeclaration` : permet de tester sans DOM. */
export interface StyleLike {
  setProperty: (nom: string, valeur: string) => void;
  removeProperty: (nom: string) => unknown;
}

const posees = new Set<string>();

/** Pose `variables` ; retire celles posées auparavant et absentes. `null` retire tout. */
export function appliquerVariables(style: StyleLike, variables: Record<string, string> | null): void {
  for (const nom of Object.keys(variables ?? {})) {
    if (nom.startsWith("--status-")) throw new Error(`variable de statut interdite : ${nom}`);
  }
  for (const nom of [...posees]) {
    if (!variables || !(nom in variables)) {
      style.removeProperty(nom);
      posees.delete(nom);
    }
  }
  for (const [nom, valeur] of Object.entries(variables ?? {})) {
    style.setProperty(nom, valeur);
    posees.add(nom);
  }
}

/** Noms actuellement posés (tests, diagnostic). */
export const variablesPosees = (): string[] => [...posees];
