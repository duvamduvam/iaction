/*
 * T-237 — réglage « Apparence › Fonds merveilles », page Configuration.
 *
 * Composant à part (ProvidersPage.tsx est à son plafond de cliquet). Toute la
 * décision est dans fondsReglages.ts (bornes, défauts) ; ici, du DOM. Une
 * écriture qui échoue est DITE à l'écran, et le champ revient à la valeur
 * enregistrée (le service annule son changement optimiste).
 */
import { useEffect, useState } from "react";
import { PART_DECOUVERTE, VOILE, type Source } from "./fondsChoix";
import { serviceFonds, useFonds } from "./fondsInstance";
import type { ReglagesFonds } from "./fondsReglages";

const SOURCES: readonly { cle: Source; libelle: string }[] = [
  { cle: "art", libelle: "Peintures et sculptures (Wikimedia)" },
  { cle: "ia", libelle: "Art généré par IA (Civitai)" },
  { cle: "lieux", libelle: "Lieux et monuments du patrimoine mondial (Wikimedia)" },
];

const pct = (x: number) => `${Math.round(x * 100)} %`;

/** Curseur en pourcentage : suit le doigt, n'enregistre qu'au relâchement. */
function Curseur(props: {
  id: string;
  libelle: string;
  valeur: number;
  min: number;
  max: number;
  desactive: boolean;
  onValider: (v: number) => void;
}) {
  const [brouillon, setBrouillon] = useState(props.valeur);
  useEffect(() => setBrouillon(props.valeur), [props.valeur]);
  const valider = () => {
    if (brouillon !== props.valeur) props.onValider(brouillon);
  };
  return (
    <div className="field">
      <label htmlFor={props.id}>
        {props.libelle} ({pct(brouillon)})
      </label>
      <input
        id={props.id}
        type="range"
        min={Math.round(props.min * 100)}
        max={Math.round(props.max * 100)}
        step={1}
        value={Math.round(brouillon * 100)}
        disabled={props.desactive}
        onChange={(e) => setBrouillon(Number.parseInt(e.currentTarget.value, 10) / 100)}
        onPointerUp={valider}
        onBlur={valider}
        onKeyUp={valider}
      />
    </div>
  );
}

export function ApparenceFonds() {
  const { reglages, pret } = useFonds();
  const [erreur, setErreur] = useState("");

  useEffect(() => {
    void serviceFonds().demarrer();
  }, []);

  async function changer(partiel: Partial<ReglagesFonds>) {
    setErreur("");
    try {
      await serviceFonds().definirReglages(partiel);
    } catch (err) {
      setErreur(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <section className="config-section">
      <h2 className="config-section__title">Apparence</h2>
      <p className="empty-hint">
        Fonds merveilles : derrière chaque conversation, une peinture, une image créée par IA ou,
        plus rarement, un lieu remarquable, voilé pour rester lisible. Une note de 1 à 5 étoiles oriente les fonds
        suivants, sans jamais supprimer la part de découverte.
      </p>

      {erreur && <div className="result-line result-line--error">Erreur : {erreur}</div>}

      <div className="field field--inline">
        <input
          id="fonds-actif"
          type="checkbox"
          checked={reglages.actif}
          disabled={!pret}
          onChange={(e) => void changer({ actif: e.currentTarget.checked })}
        />
        <label htmlFor="fonds-actif">Fonds merveilles</label>
      </div>

      {SOURCES.map(({ cle, libelle }) => (
        <div className="field field--inline" key={cle}>
          <input
            id={`fonds-source-${cle}`}
            type="checkbox"
            checked={reglages.sources[cle]}
            // La dernière source active ne se décoche pas : il faut bien montrer quelque chose.
            disabled={!pret || !reglages.actif || (reglages.sources[cle] && Object.values(reglages.sources).filter(Boolean).length === 1)}
            onChange={(e) => void changer({ sources: { ...reglages.sources, [cle]: e.currentTarget.checked } })}
          />
          <label htmlFor={`fonds-source-${cle}`}>{libelle}</label>
        </div>
      ))}

      <Curseur
        id="fonds-voile"
        libelle="Intensité du voile"
        valeur={reglages.voile}
        min={VOILE.min}
        max={VOILE.max}
        desactive={!pret || !reglages.actif}
        onValider={(voile) => void changer({ voile })}
      />
      <Curseur
        id="fonds-decouverte"
        libelle="Part de découverte"
        valeur={reglages.decouverte}
        min={PART_DECOUVERTE.min}
        max={PART_DECOUVERTE.max}
        desactive={!pret || !reglages.actif}
        onValider={(decouverte) => void changer({ decouverte })}
      />
      <div className="field field--inline">
        <input
          id="fonds-couleurs"
          type="checkbox"
          checked={reglages.couleurs}
          disabled={!pret || !reglages.actif}
          onChange={(e) => void changer({ couleurs: e.currentTarget.checked })}
        />
        <label htmlFor="fonds-couleurs">Couleurs accordées à l'œuvre</label>
      </div>
      <p className="empty-hint">
        Les couleurs d'accent et la teinte des fonds s'accordent à l'œuvre affichée, avec un contraste
        garanti ; les couleurs d'état (ok, attention, erreur) ne changent jamais. Décocher rend le thème
        d'origine.
      </p>

      <p className="empty-hint">
        La part de découverte est un plancher : l'apprentissage des notes ne la réduit jamais, même
        quand les nouveautés plaisent moins.
      </p>
    </section>
  );
}
