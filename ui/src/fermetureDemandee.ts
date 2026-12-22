/*
 * L'agent ferme lui-même l'onglet de sa conversation (T-231) — la décision pure
 * de la page Projets.
 *
 * Le chunk `fermeture_demandee` (voir sidecar/src/fermerConversationOutil.ts)
 * ne ferme rien : il note la demande sur le runtime de la conversation. Fermer
 * dans le tour couperait la réponse en cours ; on attend donc que le tour ait
 * rendu la main ET que la file soit vide (un « /compact » ou un message en file
 * passe avant, et le message qui part annule la fermeture). Fermer un onglet n'est pas destructif : la
 * conversation reste dans le panneau « Sessions ». Feuille pure, testable sans
 * page ; le câblage vit dans envoiProjet.ts et AgentPage.tsx.
 */

/** Ce que la décision lit du runtime d'une conversation. */
export interface EtatFermeture {
  fermetureDemandee: string | null;
  streaming: boolean;
  queuedPrompts: readonly string[];
}

/** Les ids ouverts dont la fermeture est demandée, qui ne streament plus et dont la file est vide. */
export function conversationsAFermer(
  ouvertes: readonly string[],
  consulter: (id: string) => EtatFermeture | undefined,
): string[] {
  return ouvertes.filter((id) => {
    const r = consulter(id);
    return r !== undefined && r.fermetureDemandee !== null && !r.streaming && r.queuedPrompts.length === 0;
  });
}

/** Le bandeau affiché après la fermeture. */
export function messageFermetureAgent(n: number): string {
  return n === 1
    ? "L'agent a fermé la conversation — elle reste dans Sessions."
    : `L'agent a fermé ${n} conversations — elles restent dans Sessions.`;
}
