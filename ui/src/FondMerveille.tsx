/*
 * T-237 — le fond « merveille » derrière la conversation affichée.
 *
 * Monté UNE fois dans App.tsx. L'image couvre la fenêtre (`object-fit: cover`),
 * un voile de la couleur `--bg-0` la tamise, le cartouche (FondCartouche.tsx)
 * se pose dans un coin. Aucun flou, aucun `opacity`/`filter`/`mask` sur la
 * couche plein écran : voir le commentaire du fond d'horizon dans App.css
 * (T-083) — ce qui salit toute la fenêtre à chaque frappe se paie en continu.
 *
 * Les couleurs du thème s'accordent à l'œuvre (fondsPalette.ts, §9.2) via
 * `synchroniserTheme`, qui retire tout quand l'option ou la case est coupée.
 *
 * La conversation est celle que la page Chat ou la page Projets a déclarée
 * (`declarerConversation`). Sur les autres pages (Configuration, Supervision…),
 * on garde le fond de la dernière page de conversation visitée.
 *
 * Une image qui ne charge pas : l'`<img>` disparaît (le fond d'horizon
 * réapparaît), le cartouche le mentionne, et le service l'a journalisé.
 */
import { useEffect, useState } from "react";
import { FondCartouche } from "./FondCartouche";
import { serviceFonds, useFonds } from "./fondsInstance";
import { fondDe, noteDe } from "./fondsService";

const PAGES_CONVERSATION = ["chat", "projects"];

export function FondMerveille({ page }: { page: string }) {
  const etat = useFonds();
  const service = serviceFonds();
  const [pageConv, setPageConv] = useState("projects");
  const actif = etat.reglages.actif;

  useEffect(() => {
    void service.demarrer();
  }, [service]);
  useEffect(() => {
    if (PAGES_CONVERSATION.includes(page)) setPageConv(page);
  }, [page]);

  const convId = etat.convActives[pageConv];
  useEffect(() => {
    if (actif && etat.pret && convId) service.assurerFond(convId);
  }, [actif, etat.pret, convId, service]);

  const fiche = fondDe(etat, convId);
  const ficheId = fiche?.id ?? null;
  const enEchec = ficheId !== null && etat.imagesEnEchec.includes(ficheId);
  const couleurs = etat.reglages.couleurs;

  // §9.2 — le thème suit l'œuvre affichée ; fonds coupés, case décochée ou image en échec : thème d'origine.
  useEffect(() => {
    void service.synchroniserTheme(ficheId);
  }, [service, ficheId, actif, couleurs, enEchec]);

  if (!fiche) return null;

  return (
    <>
      {!enEchec && (
        <div className="fond-merveille" aria-hidden="true">
          <img
            key={fiche.id}
            className="fond-merveille__image"
            src={fiche.image}
            alt=""
            decoding="async"
            onError={() => service.signalerImageEnEchec(fiche.id)}
          />
          <div className="fond-merveille__voile" style={{ ["--fond-voile" as string]: etat.reglages.voile }} />
        </div>
      )}
      <FondCartouche
        fiche={fiche}
        note={noteDe(etat, fiche.id)}
        onNoter={(n) => service.noter(fiche.id, n)}
        imageEnEchec={enEchec}
      />
    </>
  );
}
