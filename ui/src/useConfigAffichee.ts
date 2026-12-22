/*
 * T-223 — les réglages affichés (moteur, modèle, agent…) et la conversation à
 * laquelle ils appartiennent, lus ENSEMBLE.
 *
 * La sauvegarde de fin de tour s'exécute des minutes après son envoi : elle
 * lisait l'id actif par ref (donc à jour) mais les réglages dans sa fermeture
 * (donc ceux de l'envoi). Après un changement d'onglet ou de réglage pendant
 * le tour, la conversation active recevait des valeurs qui n'étaient pas les
 * siennes. Ici les deux viennent du même rendu et ne peuvent plus se désaccorder.
 */
import { useCallback, useLayoutEffect, useRef } from "react";

export interface ConfigAffichee<C> {
  sessionId: string;
  config: C;
}

/** Les réglages affichés s'ils sont bien ceux de `id`, sinon `null` : on n'écrit rien. */
export function configPour<C>(affichee: ConfigAffichee<C>, id: string): C | null {
  return affichee.sessionId === id ? affichee.config : null;
}

/** Rend une lecture stable, valable même depuis un callback d'un ancien rendu. */
export function useConfigAffichee<C>(sessionId: string, config: C): (id: string) => C | null {
  const ref = useRef<ConfigAffichee<C>>({ sessionId, config });
  useLayoutEffect(() => {
    ref.current = { sessionId, config };
  });
  return useCallback((id: string) => configPour(ref.current, id), []);
}
