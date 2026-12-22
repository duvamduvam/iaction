/*
 * Moteur neutre : T-236 (nouvelle tentative d'une étape dont le flux est
 * coupé) et T-235 (outil `ask_user` des tours interactifs).
 *
 * Le moteur est appelé en-process (handleNeutralStart) contre un faux serveur
 * OpenAI-compatible qui parle SSE et sait COUPER la connexion en plein flux —
 * c'est le « terminated » du client HTTP, tel que le produit une coupure réelle.
 *
 * Lancement isolé : node sidecar/test/neutralRepriseQuestion.test.js
 */

import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";

import { lancer, assert, sleep, moduleCompile, makeEmitterCollector, defaultXdgConfigHome } from "./harness.mjs";

const { handleProvidersSet } = await import(moduleCompile("engine.js"));
const { handleNeutralStart, handleNeutralPermission, handleNeutralAbort } = await import(moduleCompile("neutralAgent.js"));
const { reglerDelaisReprise } = await import(moduleCompile("neutralReprise.js"));

reglerDelaisReprise([20, 30]); // 2 s / 5 s en production

/** Corps de requête reçus, dans l'ordre. */
let requetes = [];
/** Un comportement par requête : (n, corps, res) — n compté depuis 1. */
let scenario = () => {};

const serveur = http.createServer((req, res) => {
  const morceaux = [];
  req.on("data", (c) => morceaux.push(c));
  req.on("end", () => {
    const corps = JSON.parse(Buffer.concat(morceaux).toString("utf8"));
    requetes.push(corps);
    scenario(requetes.length, corps, res);
  });
});
await new Promise((r) => serveur.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${serveur.address().port}/v1`;

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const texte = (t) => sse({ choices: [{ delta: { content: t } }] });
const fin = () => sse({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } }) + "data: [DONE]\n\n";
const appelOutil = (nom, args) =>
  sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", function: { name: nom, arguments: JSON.stringify(args) } }] } }] }) +
  sse({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }) + "data: [DONE]\n\n";

function ouvrirSse(res) {
  res.writeHead(200, { "content-type": "text/event-stream" });
}
/** Coupe la connexion en plein flux : le client lève « terminated ». */
function couper(res, amorce) {
  ouvrirSse(res);
  res.write(amorce);
  setTimeout(() => res.socket.destroy(), 20);
}

const dossier = await fsp.mkdtemp(path.join(os.tmpdir(), "iaction-neutre-"));
handleProvidersSet("p", { providers: [{ id: "mock", label: "Mock", baseUrl: base, apiKey: "sk-test" }] }, makeEmitterCollector().emitter);

async function lancerTour(id, extra = {}) {
  requetes = [];
  const c = makeEmitterCollector();
  const fini = handleNeutralStart(
    id,
    { providerId: "mock", model: "m", cwd: dossier, permissionMode: "bypassPermissions", messages: [{ role: "user", content: "salut" }], ...extra },
    c.emitter,
  );
  return { c, fini };
}

const textes = (c) => c.events.filter((e) => e.kind === "chunk" && e.data.kind === "text").map((e) => e.data.delta).join("");
const noms = (corps) => (corps.tools ?? []).map((t) => t.function.name);

async function journalContient(fragment) {
  const fichier = path.join(defaultXdgConfigHome, "net.duvam.iaction", "logs", "app.jsonl");
  for (let i = 0; i < 20; i++) {
    const brut = await fsp.readFile(fichier, "utf8").catch(() => "");
    if (brut.includes(fragment)) return brut;
    await sleep(50);
  }
  return "";
}

async function testCoupureAvantOutilRejouee() {
  scenario = (n, _corps, res) => {
    if (n === 1) return couper(res, texte("Début coupé"));
    ouvrirSse(res);
    res.end(texte("Réponse complète") + fin());
  };
  const { c, fini } = await lancerTour("n-reprise-ok");
  await fini;
  const done = c.events.find((e) => e.kind === "done");
  assert(done && done.data.subtype === "success", `tour réussi attendu après reprise : ${JSON.stringify(c.events.at(-1))}`);
  assert(done.data.result === "Réponse complète", `seul le texte de l'étape réussie est le résultat, reçu ${JSON.stringify(done.data.result)}`);
  assert(requetes.length === 2, `l'étape est rejouée une fois, requêtes reçues : ${requetes.length}`);
  assert(JSON.stringify(requetes[0].messages) === JSON.stringify(requetes[1].messages), "la reprise rejoue le MÊME historique");
  assert(textes(c).includes("flux coupé, nouvelle tentative 1/2"), `note visible attendue, flux : ${textes(c)}`);
  assert(!c.events.some((e) => e.kind === "error"), "aucune erreur émise");
  const journal = await journalContient("nouvelle tentative de l'étape");
  assert(journal.includes("flux de l'étape coupé") && journal.includes("\"etape\":1") && journal.includes("ecouleMs"), "coupure journalisée (étape, temps écoulé)");
  assert(journal.includes("\"level\":\"warn\"") || journal.includes("warn"), "niveau warn");
  console.log("OK: T-236 — coupure avant outil : étape rejouée, tour réussi, note et journal");
}

async function testCoupureApresOutilErreurAvecCause() {
  scenario = (n, _corps, res) => {
    if (n === 1) {
      ouvrirSse(res);
      res.end(appelOutil("bash", { command: "echo salut" }));
      return;
    }
    couper(res, texte("x")); // étape 2 : coupée à chaque tentative
  };
  const { c, fini } = await lancerTour("n-reprise-ko");
  await fini;
  const erreur = c.events.find((e) => e.kind === "error");
  assert(erreur, "erreur attendue quand l'étape reste coupée");
  assert(requetes.length === 1 + 3, `1 étape d'outil + 3 essais de l'étape coupée, reçu ${requetes.length}`);
  assert(c.events.some((e) => e.kind === "chunk" && e.data.kind === "tool_result"), "l'outil de l'étape 1 a bien été exécuté une fois (jamais rejoué)");
  const m = erreur.data.message;
  assert(m.includes("erreur réseau: terminated"), `message d'origine conservé : ${m}`);
  assert(m.includes("cause :") && m.includes("2 nouvelles tentatives"), `la cause et les tentatives figurent dans le message : ${m}`);
  console.log("OK: T-236 — étape coupée après outil : 2 reprises puis erreur avec cause");
}

async function testArretPendantLeDelai() {
  reglerDelaisReprise([5000, 5000]);
  scenario = (_n, _corps, res) => couper(res, texte("x"));
  const { c, fini } = await lancerTour("n-reprise-abort");
  await c.waitFor((e) => e.kind === "chunk" && e.data.kind === "text" && e.data.delta.includes("nouvelle tentative"), 3000, "la note de reprise");
  handleNeutralAbort("a1", { targetId: "n-reprise-abort" }, makeEmitterCollector().emitter);
  await fini;
  const done = c.events.find((e) => e.kind === "done");
  assert(done && done.data.subtype === "aborted", "l'arrêt interrompt le délai de reprise");
  assert(requetes.length === 1, `aucune nouvelle requête après l'arrêt, reçu ${requetes.length}`);
  reglerDelaisReprise([20, 30]);
  console.log("OK: T-236 — le délai de reprise est abandonnable");
}

async function testAskUserSeulementEnInteractif() {
  scenario = (_n, _corps, res) => {
    ouvrirSse(res);
    res.end(texte("ok") + fin());
  };
  let t = await lancerTour("n-q-int", { interactive: true });
  await t.fini;
  assert(noms(requetes[0]).includes("ask_user"), `ask_user déclaré en interactif : ${noms(requetes[0])}`);
  const systeme = requetes[0].messages.find((m) => m.role === "system");
  assert(systeme && systeme.content.includes("`ask_user`") && !systeme.content.includes("mcp__studio__"), "la consigne annonce ask_user, jamais mcp__studio__ask_user");

  t = await lancerTour("n-q-fond");
  await t.fini;
  assert(!noms(requetes[0]).includes("ask_user"), `ask_user absent d'un tour de fond : ${noms(requetes[0])}`);
  assert(!requetes[0].messages.some((m) => m.role === "system"), "aucune consigne ajoutée à un tour de fond");

  // Un modèle qui l'appelle quand même, hors interactif : outil inconnu.
  scenario = (n, _c, res) => {
    ouvrirSse(res);
    res.end(n === 1 ? appelOutil("ask_user", { questions: [] }) : texte("ok") + fin());
  };
  t = await lancerTour("n-q-fond2");
  await t.fini;
  const retour = requetes[1].messages.find((m) => m.role === "tool");
  assert(retour.content.includes("outil inconnu"), `outil inconnu hors interactif : ${retour.content}`);
  console.log("OK: T-235 — ask_user déclaré en interactif seulement");
}

const QUESTIONS = [{ question: "Quelle option ?", header: "Choix", options: [{ label: "A" }, { label: "B" }] }];

async function tourAvecQuestion(id, decision, message) {
  scenario = (n, _c, res) => {
    ouvrirSse(res);
    res.end(n === 1 ? appelOutil("ask_user", { questions: QUESTIONS }) : texte("suite") + fin());
  };
  const { c, fini } = await lancerTour(id, { interactive: true });
  const demande = await c.waitFor((e) => e.kind === "chunk" && e.data.kind === "permission_request", 3000, "la question");
  assert(demande.data.toolName === "mcp__studio__ask_user", `l'UI reconnaît la question à ce nom : ${demande.data.toolName}`);
  assert(demande.data.toolInput.questions[0].question === "Quelle option ?", "les questions arrivent à l'UI");
  const r = makeEmitterCollector();
  handleNeutralPermission("rep", { targetId: id, permissionId: demande.data.permissionId, decision, message }, r.emitter);
  assert(r.events[0].data.applied === true, "la réponse est appliquée");
  await fini;
  assert(c.events.some((e) => e.kind === "done"), "le tour va à son terme");
  return requetes[1].messages.find((m) => m.role === "tool").content;
}

async function testQuestionRepondue() {
  assert((await tourAvecQuestion("n-q-oui", "allow", "Option B")) === "Option B", "la réponse de l'humain devient le résultat de l'outil");
  const sans = await tourAvecQuestion("n-q-non", "deny", "");
  assert(sans.includes("n'a pas répondu"), `question ignorée : ${sans}`);
  console.log("OK: T-235 — question posée, réponse rendue au modèle (répondue / ignorée)");
}

await lancer(
  "T-236 / T-235 — moteur neutre : reprise de flux et ask_user",
  testCoupureAvantOutilRejouee,
  testCoupureApresOutilErreurAvecCause,
  testArretPendantLeDelai,
  testAskUserSeulementEnInteractif,
  testQuestionRepondue,
);
serveur.close();
serveur.closeAllConnections?.();
await fsp.rm(dossier, { recursive: true, force: true });
