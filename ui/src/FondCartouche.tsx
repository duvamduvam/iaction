/*
 * T-237 — le cartouche du fond « merveille » : titre, auteur ou lieu, date,
 * crédit et licence de la photo, lien vers la fiche, cinq étoiles.
 *
 * Présentation pure (aucun service, aucun effet) : le composant parent branche
 * la note et l'état de l'image. Le crédit et la licence s'affichent TOUJOURS —
 * une photo CC-BY-SA l'exige, et une fiche dont Commons ne dit rien reçoit une
 * mention « non renseigné » plutôt qu'un blanc (fondsCatalogue.ts).
 */
import { sourceDe, type Fiche } from "./fondsChoix";

interface Props {
  fiche: Fiche;
  /** Note actuelle (1 à 5), `null` si l'œuvre n'est pas notée. */
  note: number | null;
  onNoter: (etoiles: number) => void;
  /** L'image n'a pas chargé : le fond normal est revenu, le cartouche le dit. */
  imageEnEchec?: boolean;
}

/** « auteur · lieu · date », sans trou. */
export function ligneDescriptive(f: Fiche): string {
  return [f.createur, f.lieu, f.date].filter((x): x is string => typeof x === "string" && x !== "").join(" · ");
}

/** « Photo : crédit — licence », jamais vide. */
export function creditAffiche(f: Fiche): string {
  return `${sourceDe(f) === "ia" ? "Image générée par IA" : "Photo"} : ${f.credit} — ${f.licence}`;
}

export function FondCartouche({ fiche, note, onNoter, imageEnEchec }: Props) {
  const description = ligneDescriptive(fiche);
  return (
    <aside className="fond-cartouche" aria-label="Fond de la conversation">
      <div className="fond-cartouche__titre">{fiche.titre}</div>
      {description && <div className="fond-cartouche__ligne">{description}</div>}
      <div className="fond-cartouche__ligne fond-cartouche__credit">{creditAffiche(fiche)}</div>
      {imageEnEchec && (
        <div className="fond-cartouche__ligne fond-cartouche__echec">Image indisponible : fond normal rétabli.</div>
      )}
      <div className="fond-cartouche__pied">
        <a href={fiche.lien} target="_blank" rel="noreferrer">
          Voir la fiche
        </a>
        <span className="fond-cartouche__etoiles" role="group" aria-label="Noter ce fond">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              className={`fond-cartouche__etoile${note !== null && n <= note ? " fond-cartouche__etoile--pleine" : ""}`}
              aria-label={`${n} étoile${n > 1 ? "s" : ""}`}
              aria-pressed={note === n}
              onClick={() => onNoter(n)}
            >
              {note !== null && n <= note ? "★" : "☆"}
            </button>
          ))}
        </span>
      </div>
    </aside>
  );
}
