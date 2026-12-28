/*
 * T-251 — interrupteur provisoire « compte perso désactivé »
 * (docs/spec-deux-comptes.md) : `comptesClaude.persoDesactive: true` à la racine
 * de `config.json`. Un seul point de redirection (`compteEffectif`) ; ce fichier
 * vérifie qu'il est suivi par la résolution, l'env, la liste, le débord, et que
 * l'interrupteur absent ne change rien.
 *
 * Foyer et config jetables : ni le `config.json` ni `~/.claude-compte2` du poste
 * ne sont lus.
 *
 * Lancement isolé : node sidecar/test/persoDesactive.test.js
 */

import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { lancer, assert, moduleCompile, defaultXdgConfigHome } from "./harness.mjs";

const foyer = await fsp.mkdtemp(path.join(os.tmpdir(), "iaction-test-foyer-"));
process.env.HOME = foyer;
process.env.USERPROFILE = foyer;
const dossierTeams = path.join(foyer, ".claude-compte2");

const compte = await import(moduleCompile("compteClaude.js"));
const fenetres = await import(moduleCompile("fenetresAbonnement.js"));
const { applyDebord, DEFAULT_DEBORD } = await import(moduleCompile("debord.js"));
const { flushWrites } = await import(moduleCompile("jsonlStore.js"));

const dossierConfig = path.join(defaultXdgConfigHome, "net.duvam.iaction");
const fichierConfig = path.join(dossierConfig, "config.json");
const fichierFenetres = path.join(dossierConfig, "usage", "claude-windows.jsonl");

let version = 0;
/** Écrit config.json (ou le retire si `contenu === null`) ; la date change à chaque appel pour invalider le cache. */
async function poserConfig(contenu) {
  await fsp.mkdir(dossierConfig, { recursive: true });
  if (contenu === null) return fsp.rm(fichierConfig, { force: true });
  await fsp.writeFile(fichierConfig, typeof contenu === "string" ? contenu : JSON.stringify(contenu));
  const t = new Date(Date.now() + 1000 * ++version);
  await fsp.utimes(fichierConfig, t, t);
}

async function poserTeams(connecte = true) {
  await fsp.mkdir(dossierTeams, { recursive: true });
  const oauth = connecte ? {} : { refreshTokenExpiresAt: Date.now() - 1000 };
  await fsp.writeFile(path.join(dossierTeams, ".credentials.json"), JSON.stringify({ claudeAiOauth: oauth }));
}
const retirerTeams = () => fsp.rm(dossierTeams, { recursive: true, force: true });

const DESACTIVE = { comptesClaude: { persoDesactive: true } };

async function testLectureTolerante() {
  for (const [contenu, attendu, nom] of [
    [null, false, "config absente"],
    ["{ pas du json", false, "JSON illisible"],
    [{}, false, "réglage absent"],
    [{ comptesClaude: { persoDesactive: false } }, false, "false"],
    [{ comptesClaude: { persoDesactive: "true" } }, false, "chaîne (pas un booléen)"],
    [{ comptesClaude: "oui" }, false, "bloc mal formé"],
    [DESACTIVE, true, "true"],
  ]) {
    await poserConfig(contenu);
    assert(compte.persoDesactive() === attendu, `${nom} : ${attendu} attendu`);
  }
  // Le réglage se relève sans redémarrage : la date du fichier invalide le cache.
  await poserConfig(DESACTIVE);
  assert(compte.persoDesactive() === true, "interrupteur levé");
  await poserConfig({});
  assert(compte.persoDesactive() === false, "interrupteur relevé : le cache doit suivre le fichier");
  console.log("OK: lecture tolérante de l'interrupteur, cache invalidé par la date du fichier");
}

async function testSansInterrupteurInchange() {
  await poserConfig(null);
  await retirerTeams();
  assert(compte.compteEffectif("perso") === "perso" && compte.compteEffectif("teams") === "teams", "redirection sans interrupteur");
  assert(compte.compteDemande(undefined) === "perso" && compte.compteDemande("perso") === "perso", "compteDemande inchangé");
  assert(compte.compteDemande("autre") === null, "id inconnu toujours null");
  const r = compte.resoudreCompte(undefined);
  assert(r.ok && r.compte === "perso" && Object.keys(r.env).length === 0, `perso implicite inchangé : ${JSON.stringify(r)}`);
  assert(Object.keys(compte.envCompte("perso")).length === 0, "envCompte perso vide");
  assert(compte.listerComptes().map((c) => c.id).join() === "perso", "perso listé sans interrupteur");
  console.log("OK: interrupteur absent — comportement d'avant");
}

async function testRedirection() {
  await poserConfig(DESACTIVE);
  await poserTeams(true);
  // compteDemande : absent et explicite perso → teams ; inconnu reste refusé.
  for (const brut of [undefined, null, "perso", "teams"]) {
    assert(compte.compteDemande(brut) === "teams", `compteDemande(${String(brut)}) doit rendre teams`);
  }
  assert(compte.compteDemande("autre") === null, "id inconnu toujours refusé");
  // resoudreCompte : perso implicite ou explicite → teams AVEC son env.
  for (const brut of [undefined, null, "perso", "teams"]) {
    const r = compte.resoudreCompte(brut);
    assert(r.ok && r.compte === "teams", `resoudreCompte(${String(brut)}) : teams attendu, reçu ${JSON.stringify(r)}`);
    assert(r.env.CLAUDE_CONFIG_DIR === dossierTeams, `env teams attendu : ${JSON.stringify(r.env)}`);
  }
  assert(!compte.resoudreCompte("autre").ok, "id inconnu refusé sous l'interrupteur");
  // envCompte("perso") rend l'env de teams (veilleur, titres, menu « / »).
  assert(compte.envCompte("perso").CLAUDE_CONFIG_DIR === dossierTeams, "envCompte perso → dossier teams");
  // meta : le tour est compté sous teams (metaAvecCompte reçoit le compte effectif de resoudreCompte).
  const meta = compte.metaAvecCompte({ a: 1 }, compte.resoudreCompte(undefined).compte);
  assert(meta.compte === "teams" && meta.a === 1, `meta compte teams attendu : ${JSON.stringify(meta)}`);
  // claude.comptes ne liste plus perso.
  assert(compte.listerComptes().map((c) => c.id).join() === "teams", "liste : teams seul");
  console.log("OK: perso → teams à la résolution, à l'env et à la liste");
}

async function testAucunRepliSurPerso() {
  await poserConfig(DESACTIVE);
  // Teams absent : refus avec la commande, jamais perso.
  await retirerTeams();
  for (const brut of [undefined, "perso", "teams"]) {
    const r = compte.resoudreCompte(brut);
    assert(!r.ok && r.message.includes(compte.COMMANDE_CONNEXION_TEAMS), `refus attendu (${String(brut)}) : ${JSON.stringify(r)}`);
  }
  assert(compte.listerComptes().length === 0, "aucun compte listé : ni perso, ni teams absent");
  // Teams déconnecté : refus aussi.
  await poserTeams(false);
  const r = compte.resoudreCompte(undefined);
  assert(!r.ok && r.message.includes("session expirée") && r.message.includes(compte.COMMANDE_CONNEXION_TEAMS), `déconnecté : ${JSON.stringify(r)}`);
  console.log("OK: aucun repli sur perso (teams absent ou déconnecté = refus avec la commande)");
}

async function testFoyerInjecte() {
  // La lecture passe par PathEnv : un autre poste (autre config) n'est pas celui du processus.
  const autre = await fsp.mkdtemp(path.join(os.tmpdir(), "iaction-test-autre-"));
  const e = { platform: "linux", env: { XDG_CONFIG_HOME: autre }, home: autre };
  await poserConfig({});
  assert(compte.persoDesactive(e) === false, "config de l'autre poste absente");
  await fsp.mkdir(path.join(autre, "net.duvam.iaction"), { recursive: true });
  await fsp.writeFile(path.join(autre, "net.duvam.iaction", "config.json"), JSON.stringify(DESACTIVE));
  assert(compte.persoDesactive(e) === true, "PathEnv injecté ignoré");
  assert(compte.compteEffectif("perso", e) === "teams" && compte.compteEffectif("perso") === "perso", "deux postes, deux réponses");
  await fsp.rm(autre, { recursive: true, force: true });
  console.log("OK: lecture par PathEnv injectable");
}

const iso = (msAvant) => new Date(Date.now() - msAvant).toISOString();
const fenetre = (pct) => ({ five_hour: { utilization: pct, resetsAt: "2026-11-05T18:00:00Z" }, seven_day: { utilization: pct, resetsAt: "2026-11-09T00:00:00Z" } });
const cible = { engine: "claude", providerId: null, model: "sonnet" };
const table = { trivial: { engine: "neutral", providerId: "ollama", model: "x" } };
const cfgDebord = { ...DEFAULT_DEBORD, seuilPct: 90 };

async function testFenetresEtDebord() {
  await fsp.mkdir(path.dirname(fichierFenetres), { recursive: true });
  await fsp.writeFile(
    fichierFenetres,
    [
      { ts: iso(3000), windows: fenetre(99) }, // perso saturé
      { ts: iso(2000), compte: "teams", windows: fenetre(10) }, // teams libre
    ].map((l) => JSON.stringify(l)).join("\n") + "\n",
  );
  // Sans interrupteur : le débord lit perso (99 %).
  await poserConfig(null);
  const sans = await fenetres.readLatestClaudeWindows();
  assert(sans.fiveHourPct === 99, `perso attendu sans interrupteur : ${JSON.stringify(sans)}`);

  // Sous l'interrupteur : le compte principal est teams (10 %), perso (99 %) n'influence plus rien.
  await poserConfig(DESACTIVE);
  const avec = await fenetres.readLatestClaudeWindows();
  assert(avec.fiveHourPct === 10, `teams attendu sous l'interrupteur : ${JSON.stringify(avec)}`);
  const calme = await applyDebord(cfgDebord, cible, table);
  assert(calme.debord === null, `aucun débord attendu (teams à 10 %) : ${JSON.stringify(calme.debord)}`);
  // Inversement : teams saturé fait déborder, perso (à 10 %) n'y change rien.
  await fsp.writeFile(
    fichierFenetres,
    [{ ts: iso(3000), windows: fenetre(10) }, { ts: iso(2000), compte: "teams", windows: fenetre(95) }].map((l) => JSON.stringify(l)).join("\n") + "\n",
  );
  const sature = await applyDebord(cfgDebord, cible, table);
  assert(sature.debord?.active === true, `teams à 95 % doit déborder sous l'interrupteur : ${JSON.stringify(sature.debord)}`);
  await poserConfig(null);
  const sansSature = await applyDebord(cfgDebord, cible, table);
  assert(sansSature.debord === null, "sans interrupteur, perso à 10 % ne déborde pas");
  await poserConfig(DESACTIVE);

  // Un instantané écrit sans compte est noté `teams` (champ écrit hors perso).
  fenetres.reinitialiserCadenceInstantanes?.();
  fenetres.recordClaudeWindowsSnapshot({ five_hour: { utilization: 42 }, seven_day: { utilization: 42 } });
  await flushWrites();
  const lignes = (await fsp.readFile(fichierFenetres, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert(lignes.at(-1).compte === "teams", `ligne notée teams attendue : ${JSON.stringify(lignes.at(-1))}`);
  await poserConfig(null);
  console.log("OK: fenêtres et débord lisent le compte effectif");
}

await lancer(
  "compte perso désactivé (T-251)",
  testLectureTolerante,
  testSansInterrupteurInchange,
  testRedirection,
  testAucunRepliSurPerso,
  testFoyerInjecte,
  testFenetresEtDebord,
);
await fsp.rm(foyer, { recursive: true, force: true }).catch(() => {});
