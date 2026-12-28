/*
 * T-237 — réglages « Apparence › Fonds merveilles » (clé `apparence.fonds` de
 * la config non-secrète, voir appConfig.ts).
 *
 * ⚠ `writeConfig` fusionne à la RACINE seulement : écrire `{ apparence: { fonds } }`
 * effacerait toute autre sous-clé d'`apparence`. On relit donc `apparence` et on
 * n'y remplace que `fonds`.
 *
 * La normalisation est pure : une valeur absente, hors bornes ou de mauvais type
 * retombe sur le défaut ou sur la borne — jamais sur une exception au démarrage.
 */
import { readConfig, writeConfig } from "./appConfig";
import { borner, PART_DECOUVERTE, SOURCES_DEFAUT, VOILE, type SourcesActives } from "./fondsChoix";

export interface ReglagesFonds {
  /** Désactivé par défaut. */
  actif: boolean;
  /** Opacité du voile `--bg-0` posé sur l'image, de 0,60 à 0,90. */
  voile: number;
  /** Part de découverte `p`, de 0,20 à 0,60 — jamais modifiée par l'apprentissage. */
  decouverte: number;
  /** « Couleurs accordées à l'œuvre » (§9.2) : cochée par défaut, sans effet tant que les fonds sont coupés. */
  couleurs: boolean;
  /** Sources des fonds (T-252) ; au moins une reste toujours active. */
  sources: SourcesActives;
}

export const REGLAGES_DEFAUT: ReglagesFonds = {
  actif: false,
  voile: VOILE.defaut,
  decouverte: PART_DECOUVERTE.defaut,
  couleurs: true,
  sources: SOURCES_DEFAUT,
};

function normaliserSources(raw: unknown): SourcesActives {
  const r = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const s: SourcesActives = { art: r.art !== false, ia: r.ia !== false, lieux: r.lieux !== false };
  return s.art || s.ia || s.lieux ? s : SOURCES_DEFAUT;
}

export function normaliserReglages(raw: unknown): ReglagesFonds {
  const r = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  return {
    actif: r.actif === true,
    voile: borner(r.voile, VOILE.min, VOILE.max, VOILE.defaut),
    decouverte: borner(r.decouverte, PART_DECOUVERTE.min, PART_DECOUVERTE.max, PART_DECOUVERTE.defaut),
    couleurs: r.couleurs !== false,
    sources: normaliserSources(r.sources),
  };
}

export async function lireReglages(): Promise<ReglagesFonds> {
  const conf = await readConfig();
  const apparence = conf.apparence;
  return normaliserReglages(typeof apparence === "object" && apparence !== null ? (apparence as Record<string, unknown>).fonds : undefined);
}

export async function ecrireReglages(reglages: ReglagesFonds): Promise<void> {
  const conf = await readConfig();
  const apparence = typeof conf.apparence === "object" && conf.apparence !== null ? (conf.apparence as Record<string, unknown>) : {};
  await writeConfig({ apparence: { ...apparence, fonds: normaliserReglages(reglages) } });
}
