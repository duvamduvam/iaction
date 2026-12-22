/**
 * Parcours du dossier `.iaction/connaissances/` (T-245).
 *
 * Le contrat publié aux projets (`connaissances/iaction.md`) dit que « les
 * liens symboliques sont suivis ». Le parcours n'était pourtant pas récursif :
 * un lien vers un DOSSIER (dans un projet : `connaissances/site -> docs du site`) était
 * listé puis écarté par collectSources (`!stat.isFile()`). Constat du
 * 2026-12-11 : l'index construit au démarrage de l'app ne contenait aucune
 * page du site et écrasait l'index complet d'un script du projet, qui devait
 * ensuite tout recalculer.
 *
 * Règles (alignées sur le script de réindexation d'un projet, pour que les deux
 * écrivains produisent le même périmètre et ne se contredisent plus) :
 * - premier niveau : tout fichier, comme avant (la détection binaire de
 *   readTextSource écarte ce qui n'est pas du texte) ;
 * - sous-dossiers, y compris atteints par un lien : seulement les extensions
 *   texte de EXTENSIONS_SOUS_DOSSIERS (un dossier lié peut contenir des
 *   images, du JSON de configuration…) ;
 * - dossiers cachés et `node_modules` ignorés ; un dossier déjà visité (même
 *   chemin réel) n'est pas reparcouru : une boucle de liens ne bloque rien ;
 * - les chemins rendus restent ceux VUS DEPUIS le projet (lien non résolu) :
 *   ce sont les libellés de l'index, stables d'un poste à l'autre ;
 * - ordre alphabétique (index reproductible), plafond MAX_FICHIERS.
 */
import { promises as fsp } from "node:fs";
import path from "node:path";

import * as journal from "./journal.js";

export const EXTENSIONS_SOUS_DOSSIERS = [".md", ".mdx", ".markdown", ".txt"];
export const MAX_FICHIERS = 5000;

function dossierIgnore(nom: string): boolean {
  return nom.startsWith(".") || nom === "node_modules";
}

/** Fichiers de `racine` et de ses sous-dossiers (liens suivis) — [] si absent. */
export async function listerConnaissances(racine: string): Promise<string[]> {
  const sortie: string[] = [];
  const visites = new Set<string>();
  let plafondAtteint = false;

  async function parcourir(dossier: string, profondeur: number): Promise<void> {
    let reel: string;
    try {
      reel = await fsp.realpath(dossier);
    } catch {
      return;
    }
    if (visites.has(reel)) return;
    visites.add(reel);

    let entrees;
    try {
      entrees = await fsp.readdir(dossier, { withFileTypes: true });
    } catch {
      return;
    }
    entrees.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entrees) {
      if (sortie.length >= MAX_FICHIERS) {
        plafondAtteint = true;
        return;
      }
      const chemin = path.join(dossier, e.name);
      let estDossier = e.isDirectory();
      if (e.isSymbolicLink()) {
        try {
          estDossier = (await fsp.stat(chemin)).isDirectory();
        } catch {
          continue; // lien cassé
        }
      }
      if (estDossier) {
        if (!dossierIgnore(e.name)) await parcourir(chemin, profondeur + 1);
        continue;
      }
      if (!e.isFile() && !e.isSymbolicLink()) continue;
      if (profondeur > 0 && !EXTENSIONS_SOUS_DOSSIERS.includes(path.extname(e.name).toLowerCase())) continue;
      sortie.push(chemin);
    }
  }

  await parcourir(racine, 0);
  if (plafondAtteint) {
    // `warn` : l'index reste utilisable, il est seulement incomplet.
    journal.warn("knowledge", "connaissances tronquées (plafond de fichiers)", {
      fields: { dossier: racine, plafond: MAX_FICHIERS },
    });
  }
  return sortie;
}
