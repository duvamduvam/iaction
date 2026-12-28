/*
 * T-237 — le service des fonds branché sur l'application (Tauri, journal,
 * réseau du navigateur). Tout le reste vit dans fondsService.ts, injectable et
 * testé ; ici ne reste que le câblage et le hook React.
 *
 * Le service est créé à la PREMIÈRE demande, pas à l'import : un test qui
 * importe un composant n'ouvre ni disque ni réseau.
 */
import { useSyncExternalStore } from "react";
import { logInfo, logWarn } from "./journal";
import { creerServiceFonds, type EtatFonds, type ServiceFonds } from "./fondsService";
import { ecrireReglages, lireReglages } from "./fondsReglages";
import { stateRead, stateWrite } from "./stateClient";
import { extrairePalette } from "./fondsPaletteCanvas";
import { appliquerVariables } from "./fondsThemeDom";

/** Délai d'une requête Wikidata/Commons : une requête SPARQL de socle dépasse volontiers 40 s. */
const DELAI_RESEAU_MS = 90_000;

let instance: ServiceFonds | null = null;

export function serviceFonds(): ServiceFonds {
  instance ??= creerServiceFonds({
    lire: (nom) => stateRead(nom),
    ecrire: (nom, valeur) => stateWrite(nom, valeur),
    lireReglages,
    ecrireReglages,
    fetcher: (url) => fetch(url, { signal: AbortSignal.timeout(DELAI_RESEAU_MS) }),
    rng: Math.random,
    maintenant: () => new Date(),
    journal: {
      info: (msg, champs) => logInfo("ui", msg, { fields: champs }),
      warn: (msg, champs) => logWarn("ui", msg, { fields: champs }),
    },
    extrairePalette: (url) => extrairePalette(url),
    appliquerTheme: (variables) => appliquerVariables(document.documentElement.style, variables),
    prechargerImage: (url, enEchec) => {
      const img = new Image();
      img.onerror = () => enEchec("chargement impossible");
      img.src = url;
    },
  });
  return instance;
}

const abonner = (cb: () => void) => serviceFonds().abonner(cb);
const instantane = () => serviceFonds().instantane();

/** Instantané réactif des fonds ; le service démarre au premier usage. */
export function useFonds(): EtatFonds {
  return useSyncExternalStore(abonner, instantane);
}
