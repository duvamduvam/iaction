import fs from "node:fs";
import path from "node:path";
import { currentEnv, globalConfigRoot, type PathEnv } from "./appPaths.js";

/*
 * T-251 — interrupteur provisoire « compte perso désactivé » : `comptesClaude.persoDesactive:
 * true` à la racine de `config.json` du poste (docs/spec-deux-comptes.md). Lecture tolérante
 * (fichier absent, illisible ou sans le réglage = `false`), mise en cache tant que le fichier
 * ne change ni de date ni de taille : `compteEffectif` est appelé à chaque tour et à chaque
 * battement de sonde, il ne relit donc pas le disque à chaque fois.
 */
const cachePersoDesactive = new Map<string, { mtimeMs: number; taille: number; valeur: boolean }>();

function lirePersoDesactive(fichier: string): boolean {
  let st: fs.Stats;
  try {
    st = fs.statSync(fichier);
  } catch {
    cachePersoDesactive.delete(fichier);
    return false;
  }
  const vu = cachePersoDesactive.get(fichier);
  if (vu && vu.mtimeMs === st.mtimeMs && vu.taille === st.size) return vu.valeur;
  let valeur = false;
  try {
    const doc: unknown = JSON.parse(fs.readFileSync(fichier, "utf8"));
    const bloc = typeof doc === "object" && doc !== null ? (doc as Record<string, unknown>).comptesClaude : null;
    valeur = typeof bloc === "object" && bloc !== null && (bloc as Record<string, unknown>).persoDesactive === true;
  } catch {
    valeur = false;
  }
  cachePersoDesactive.set(fichier, { mtimeMs: st.mtimeMs, taille: st.size, valeur });
  return valeur;
}

/** Le compte perso est-il désactivé sur ce poste ? */
export function persoDesactive(e: PathEnv = currentEnv()): boolean {
  return lirePersoDesactive(path.join(globalConfigRoot(e), "config.json"));
}
