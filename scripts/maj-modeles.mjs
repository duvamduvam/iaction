#!/usr/bin/env node
/**
 * Adopter les nouveaux modèles Claude en UNE commande (T-265).
 *
 *   npm run modeles:maj                  adopte tout ce que la veille signale
 *   npm run modeles:maj -- claude-xxx    seulement ce modèle
 *
 * Avant, chaque sortie de modèle demandait une douzaine de retouches à la main
 * (T-143, T-212, T-263). Dans l'ordre, et arrêt au premier échec :
 *   1. trouve les nouveaux modèles (même détection que veille-modeles.mjs) ;
 *   2. monte l'agent SDK si le dernier publié est plus récent ;
 *   3. fait un vrai appel avec chaque modèle : connu du CLI ne veut pas dire
 *      servi par l'abonnement ;
 *   4. remplace l'ancien modèle de la famille partout où il est le « courant »,
 *      et le garde parmi les modèles hérités.
 * Ne commite rien. Tarif et note du sélecteur restent à relire à la main.
 */
import { execFileSync } from "node:child_process";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { comparerVersions, idsDuSdkInstalle, idsDuSdkPublie, lireIdsListe, nouveautes, versionInstallee, versionPubliee } from "./veille-modeles.mjs";

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LISTE = "ui/src/modelesAbonnementClaude.ts";

/** Fichiers où l'id désigne le modèle COURANT. Les autres mentions sont de l'histoire ou des jeux d'essai : intactes. */
export const PORTEURS = [
  LISTE,
  "ui/src/modeleDefaut.ts",
  "ui/src/routerAdmin.ts",
  "sidecar/src/router.ts",
  "sidecar/src/changerModele.ts",
  "docs/protocol.md",
  "fixtures/protocole/claude-model-change-chunk.json",
  "ui/src/changementModele.test.ts",
  "ui/src/escaladeSignal.test.ts",
  "ui/src/modeleDefaut.test.ts",
  "ui/src/modelesAbonnementClaude.test.ts",
  "sidecar/test/changerModele.test.js",
  "sidecar/test/orchestrateurRoutage.test.js",
  "sidecar/test/protocol.test.js",
  "sidecar/test/temoins.test.js",
];

const famille = (id) => id.split("-")[1];
const libelle = (id) => id.replace(/^claude-([a-z])([a-z]+)-(\d+)(?:-(\d+))?$/, (_, a, b, x, y) => `${a.toUpperCase()}${b} ${x}${y ? `.${y}` : ""}`);

/** Un seul nouveau par famille (le plus récent), avec l'ancien qu'il remplace. */
export function remplacements(nouveaux, liste) {
  const parFamille = new Map();
  // Tri numérique : « 5-10 » passe après « 5-9 ».
  for (const id of [...nouveaux].sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) parFamille.set(famille(id), id);
  return [...parFamille].flatMap(([f, nouveau]) => {
    const ancien = liste.find((id) => famille(id) === f);
    return ancien ? [{ ancien, nouveau }] : [];
  });
}

/** Remplace l'id entier (jamais un préfixe) et son libellé dans les tests. */
export function appliquerTexte(fichier, texte, { ancien, nouveau }, date) {
  let sortie = texte.replace(new RegExp(`(["\`])${ancien}(?=(\\[1m\\])?["\`])`, "g"), `$1${nouveau}`);
  if (fichier === "ui/src/changementModele.test.ts") sortie = sortie.replaceAll(libelle(ancien), libelle(nouveau));
  if (fichier !== LISTE) return sortie;
  // Les commentaires citent les ids entre accents graves : l'histoire ne se réécrit pas.
  sortie = texte.replace(`id: "${ancien}"`, `id: "${nouveau}"`);
  const herites = /(MODELES_HERITES_CLAUDE[^=]*= \[\n)/;
  const avant = "\n *\n * AVANT d'ajouter un id ici";
  if (sortie === texte || !herites.test(sortie) || !sortie.includes(avant)) throw new Error(`${LISTE} a changé de forme : mettre scripts/maj-modeles.mjs à jour`);
  return sortie
    .replace(herites, `$1  { id: "${ancien}", efforts: NIVEAUX_EFFORT }, // sorti le ${date}\n`)
    .replace(avant, `\n * \`${ancien}\` est sorti le ${date}, remplacé par \`${nouveau}\`\n * (npm run modeles:maj).${avant}`);
}

const lancer = (cmd, args, options = {}) => execFileSync(cmd, args, { cwd: RACINE, stdio: "inherit", ...options });

function essayer(modele) {
  const cli = path.join(RACINE, "node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude");
  const brut = execFileSync(cli, ["-p", "Réponds juste : ok", "--model", modele, "--output-format", "json", "--max-turns", "1"], {
    cwd: os.tmpdir(), encoding: "utf8", input: "", timeout: 180_000,
  });
  const json = JSON.parse(brut);
  const fin = Array.isArray(json) ? json.at(-1) : json;
  if (fin.is_error || !Object.keys(fin.modelUsage ?? {}).some((id) => id.startsWith(modele))) throw new Error(`${modele} ne répond pas : ${fin.result ?? "réponse vide"}`);
}

async function principal() {
  const demandes = process.argv.slice(2);
  const liste = lireIdsListe((await fsp.readFile(path.join(RACINE, LISTE), "utf8")).split("export const MODELES_HERITES_CLAUDE")[0]);
  const [installee, publiee] = [await versionInstallee(), versionPubliee()];
  const aMonter = comparerVersions(installee, publiee) < 0;
  const trouves = nouveautes(aMonter ? await idsDuSdkPublie(publiee) : await idsDuSdkInstalle(), liste);
  const inconnus = demandes.filter((id) => !trouves.includes(id));
  if (inconnus.length > 0) throw new Error(`pas une nouveauté du SDK ${publiee} : ${inconnus.join(", ")}`);
  const plan = remplacements(demandes.length > 0 ? demandes : trouves, liste);
  if (plan.length === 0) return console.log(`Rien à faire : la liste est à jour (SDK publié ${publiee}).`);

  if (aMonter) {
    // L'application ouverte se sert du CLI qu'on s'apprête à remplacer.
    try {
      execFileSync("node", ["scripts/session-en-cours.mjs"], { cwd: RACINE, stdio: "pipe" });
    } catch {
      throw new Error("ferme d'abord l'application : l'agent SDK qu'elle utilise doit être remplacé");
    }
    console.log(`Agent SDK ${installee} → ${publiee}`);
    const manifeste = path.join(RACINE, "sidecar/package.json");
    const texte = await fsp.readFile(manifeste, "utf8");
    await fsp.writeFile(manifeste, texte.replace(/("@anthropic-ai\/claude-agent-sdk": ")[^"]+/, `$1^${publiee}`));
    lancer("npm", ["install", "--no-audit", "--no-fund"]);
  }
  for (const { nouveau } of plan) {
    essayer(nouveau);
    console.log(`${nouveau} répond.`);
  }

  // Tout est calculé avant la première écriture : pas de mise à jour à moitié faite.
  const date = new Date().toLocaleDateString("sv-SE");
  const ecritures = [];
  for (const fichier of PORTEURS) {
    const chemin = path.join(RACINE, fichier);
    const avant = await fsp.readFile(chemin, "utf8");
    const apres = plan.reduce((t, r) => appliquerTexte(fichier, t, r, date), avant);
    if (apres !== avant) ecritures.push([chemin, apres, fichier]);
  }
  for (const [chemin, apres, fichier] of ecritures) {
    await fsp.writeFile(chemin, apres);
    console.log(`  ${fichier}`);
  }
  for (const { ancien, nouveau } of plan) console.log(`${ancien} → ${nouveau}`);
  console.log(`Reste : relire la note du sélecteur (${LISTE}), puis « npm run verif » et relancer l'application.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await principal().catch((err) => {
    console.error(`modeles:maj : ${err.message}`);
    process.exitCode = 1;
  });
}
