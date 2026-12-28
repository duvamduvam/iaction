#!/usr/bin/env node
/**
 * T-240 — vérification EN RÉEL du catalogue de départ des fonds merveilles.
 *
 * À la demande (`npm run fonds:verifier`), jamais en CI : elle interroge
 * Wikimedia. Pour chaque œuvre de `ui/src/fondsDepart.ts`, elle suit les
 * redirections de l'URL d'affichage (`Special:FilePath/…?width=1920`) et de la
 * miniature de 250 px que l'extraction de palette demande à l'API, et exige
 * `200` avec un `Content-Type` en `image/*`. Code de sortie non nul au moindre
 * écart. Le test unitaire du catalogue vérifie le crédit, pas que l'image se
 * charge : c'est ce trou-là qu'elle comble (La Nuit étoilée, 422).
 *
 * Les fichiers sont lus dans le source TypeScript (le script reste du JS pur,
 * sans compilation). Pauses entre requêtes et User-Agent identifié : Wikimedia
 * répond 429 aux clients anonymes qui vont vite.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const racine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(path.join(racine, "ui", "src", "fondsDepart.ts"), "utf8");
const COMMONS = "https://commons.wikimedia.org"; // audit-publication:ok — hôte public Wikimedia
const ENTETES = { "User-Agent": "IAction-verification-fonds/1.0 (controle ponctuel du catalogue de depart)" };
const PAUSE_MS = 1500;
const ESSAIS = 5;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** `[{ id, fichier }]` : le nom de fichier est déjà encodé pour une URL. */
export function lireOeuvres(texte) {
  const out = [];
  const re = /"id":\s*"(Q\d+)"[\s\S]*?"image":\s*"([^"]+)"/g;
  for (let m; (m = re.exec(texte)); ) out.push({ id: m[1], fichier: m[2] });
  return out;
}

async function demander(url) {
  for (let essai = 1; ; essai++) {
    const rep = await fetch(url, { headers: ENTETES, redirect: "follow" });
    if (rep.status !== 429 || essai >= ESSAIS) return rep;
    await pause(PAUSE_MS * 4 * essai);
  }
}

async function verifierImage(url) {
  const rep = await demander(url);
  const type = rep.headers.get("content-type") ?? "";
  await rep.body?.cancel();
  return rep.status === 200 && /^image\//i.test(type) ? null : `HTTP ${rep.status} ${type || "(sans type)"}`;
}

/** URL de la miniature 250 px, comme le fait `extrairePalette`. */
async function urlMiniature(fichier) {
  const api =
    `${COMMONS}/w/api.php?action=query&prop=imageinfo&iiprop=url&iiurlwidth=250&format=json&origin=*` +
    `&titles=${encodeURIComponent(`File:${decodeURIComponent(fichier)}`)}`;
  const rep = await demander(api);
  if (!rep.ok) throw new Error(`API Commons HTTP ${rep.status}`);
  const pages = (await rep.json())?.query?.pages ?? {};
  for (const p of Object.values(pages)) if (typeof p.imageinfo?.[0]?.thumburl === "string") return p.imageinfo[0].thumburl;
  throw new Error("miniature absente de la réponse de Commons");
}

async function principal() {
  const oeuvres = lireOeuvres(source);
  if (oeuvres.length < 20) {
    console.error(`Catalogue illisible : ${oeuvres.length} œuvre(s) trouvée(s).`);
    process.exit(2);
  }
  let echecs = 0;
  for (const { id, fichier } of oeuvres) {
    const cibles = [["affichage 1920 px", `${COMMONS}/wiki/Special:FilePath/${fichier}?width=1920`]];
    const problemes = [];
    for (const [nom, url] of cibles) {
      const p = await verifierImage(url).catch((e) => String(e.message ?? e));
      if (p) problemes.push(`${nom} : ${p}`);
      await pause(PAUSE_MS);
    }
    try {
      const p = await verifierImage(await urlMiniature(fichier));
      if (p) problemes.push(`miniature 250 px : ${p}`);
    } catch (e) {
      problemes.push(`miniature 250 px : ${e.message ?? e}`);
    }
    await pause(PAUSE_MS);
    if (problemes.length) {
      echecs++;
      console.error(`ECHEC ${id} ${decodeURIComponent(fichier)}\n  ${problemes.join("\n  ")}`);
    } else {
      console.log(`ok    ${id} ${decodeURIComponent(fichier)}`);
    }
  }
  console.log(`${oeuvres.length - echecs}/${oeuvres.length} œuvres vérifiées.`);
  process.exit(echecs === 0 ? 0 : 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await principal();
