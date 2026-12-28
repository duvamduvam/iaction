/*
 * Outil `fermer_conversation` (T-231) — l'agent ferme lui-même l'onglet de sa
 * conversation. Copie de compacterOutil.test.js, deux étages :
 *  1. en-process, sans SDK : le cœur (`executerFermerConversation`) contre un
 *     faux pont, et la fabrique contre un faux `sdk.tool` (schéma zod RÉEL) ;
 *  2. un vrai sidecar (faux SDK fakeClaudeModele.mjs, serveur de substitution
 *     IACTION_FAKE_CLAUDE_STUDIO=1 dont les gestionnaires sont les vrais) :
 *     chunk `fermeture_demandee`, exposition selon `interactive`, `chatOnly`
 *     et `modeleVerrouille`, annonce de l'instruction système.
 *
 * Lancement isolé : node sidecar/test/fermerConversationOutil.test.js
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, dossierTest, entry, fail, lancer, moduleCompile } from "./harness.mjs";

const { executerFermerConversation, creerOutilFermerConversation, FERMER_CONVERSATION_TOOL_NAME, REPONSE_FERMER_CONVERSATION } = await import(
  moduleCompile("fermerConversationOutil.js")
);
const { ANNONCE_CHANGER_MODELE, ANNONCE_FERMER_CONVERSATION } = await import(moduleCompile("paletteTour.js"));
const { z } = await import("zod/v4");

function pont() {
  const emis = [];
  return { emis, emettre: (raison) => emis.push(raison), sessionId: () => "s-test" };
}

await lancer(
  "fermer_conversation — cœur de l'outil",
  async () => {
    const p = pont();
    const texte = executerFermerConversation({ raison: "l'utilisateur a demandé de fermer" }, p);
    assert(JSON.stringify(p.emis) === JSON.stringify(["l'utilisateur a demandé de fermer"]), `émission : ${JSON.stringify(p.emis)}`);
    assert(texte === REPONSE_FERMER_CONVERSATION, texte);
    assert(/fin de ce tour/.test(texte) && /sans autre action/.test(texte), texte);
    console.log("OK: raison émise, réponse « fermeture programmée » rendue au modèle");
  },
  async () => {
    let capte = null;
    const sdk = { tool: (nom, description, schema, gestionnaire) => (capte = { nom, description, schema, gestionnaire }) };
    const p = pont();
    creerOutilFermerConversation(sdk, z, p);
    assert(capte.nom === "fermer_conversation", capte.nom);
    assert(FERMER_CONVERSATION_TOOL_NAME === "mcp__studio__fermer_conversation", FERMER_CONVERSATION_TOOL_NAME);
    assert(/UNIQUEMENT/.test(capte.description) && /jamais de ta propre initiative/.test(capte.description), capte.description);
    const schema = z.object(capte.schema);
    assert(schema.safeParse({ raison: "r" }).success, "entrée minimale valide");
    assert(!schema.safeParse({}).success, "raison obligatoire");
    assert(!schema.safeParse({ raison: "" }).success, "raison vide refusée");
    const res = await capte.gestionnaire({ raison: "r" });
    assert(res.content[0].type === "text" && res.content[0].text === REPONSE_FERMER_CONVERSATION && res.isError === undefined, JSON.stringify(res));
    assert(p.emis.length === 1, "le gestionnaire passe par le cœur");
    console.log("OK: fabrique d'outil — nom, description, schéma, résultat");
  },
);

/* ── Un vrai sidecar piloté (faux SDK dédié) ────────────────────────────── */

async function avecSidecar(corps) {
  const child = spawn(process.execPath, [entry], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      IACTION_FAKE_CLAUDE: "1",
      IACTION_FAKE_CLAUDE_MODULE: path.join(dossierTest, "fakeClaudeModele.mjs"),
      IACTION_FAKE_CLAUDE_STUDIO: "1",
    },
  });
  const received = [];
  const waiters = [];
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      fail(`ligne non-JSON sur stdout : ${line}`);
      return;
    }
    received.push(evt);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].predicate(evt)) {
        clearTimeout(waiters[i].timer);
        waiters.splice(i, 1)[0].resolve(evt);
      }
    }
  });
  const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  const waitFor = (predicate, label) => {
    const existing = received.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const w = { predicate, resolve };
      w.timer = setTimeout(() => reject(new Error(`timeout en attendant ${label}`)), 5000);
      waiters.push(w);
    });
  };
  try {
    await waitFor((e) => e.event === "ready", "ready");
    return await corps({ send, waitFor, received });
  } finally {
    child.kill();
  }
}

/** Lance un tour et rend { chunks, rapport } (le `result` JSON du faux SDK). */
async function tour(ctx, id, scenario, params = {}) {
  const cwd = await fsp.mkdtemp(path.join(os.tmpdir(), "iaction-test-fermer-"));
  try {
    ctx.send({
      id,
      method: "claude.start",
      params: { cwd, prompt: JSON.stringify(scenario), model: "claude-opus-5-5", interactive: true, ...params },
    });
    const done = await ctx.waitFor((e) => e.id === id && e.event !== "chunk", `fin du tour ${id}`);
    assert(done.event === "done", `done attendu : ${JSON.stringify(done)}`);
    const chunks = ctx.received.filter((e) => e.id === id && e.event === "chunk").map((e) => e.data);
    return { chunks, rapport: JSON.parse(done.data.result) };
  } finally {
    await fsp.rm(cwd, { recursive: true, force: true });
  }
}

/** Texte de l'instruction système, quelle que soit sa forme (preset + append, ou chaîne). */
function texteInstruction(systemPrompt) {
  if (typeof systemPrompt === "string") return systemPrompt;
  return systemPrompt?.append ?? "";
}

await lancer("fermer_conversation — dans un vrai sidecar", async () => {
  await avecSidecar(async (ctx) => {
    const scenario = { fermer_conversation: [{ raison: "demandé par l'utilisateur" }] };
    const ok = await tour(ctx, "t-ok", scenario);
    const demandes = ok.chunks.filter((c) => c.kind === "fermeture_demandee");
    assert(demandes.length === 1, `un chunk fermeture_demandee attendu : ${JSON.stringify(ok.chunks)}`);
    assert(JSON.stringify(demandes[0]) === JSON.stringify({ kind: "fermeture_demandee", raison: "demandé par l'utilisateur" }), JSON.stringify(demandes[0]));
    assert(ok.rapport.resultatsFermer[0].content[0].text === REPONSE_FERMER_CONVERSATION, JSON.stringify(ok.rapport.resultatsFermer));
    const instr = texteInstruction(ok.rapport.systemPrompt);
    assert(instr.includes(ANNONCE_FERMER_CONVERSATION) && instr.includes(ANNONCE_CHANGER_MODELE), `annonces attendues : ${instr}`);
    console.log("OK: tour interactif — chunk émis, réponse rendue, annonces présentes");

    const verrou = await tour(ctx, "t-verrou", scenario, { modeleVerrouille: true });
    assert(verrou.rapport.outils.includes("fermer_conversation") && !verrou.rapport.outils.includes("changer_modele"), JSON.stringify(verrou.rapport.outils));
    assert(verrou.chunks.some((c) => c.kind === "fermeture_demandee"), "modeleVerrouille ⇒ fermer_conversation reste actif");
    const instrVerrou = texteInstruction(verrou.rapport.systemPrompt);
    assert(instrVerrou.includes(ANNONCE_FERMER_CONVERSATION) && !instrVerrou.includes(ANNONCE_CHANGER_MODELE), `annonce de changer_modele hors verrou seulement : ${instrVerrou}`);
    console.log("OK: modeleVerrouille — fermer_conversation exposé et annoncé");

    const pur = await tour(ctx, "t-pur", scenario, { chatOnly: true });
    assert(pur.rapport.hasStudio === false && pur.rapport.resultatsFermer[0].absent === true, "chatOnly ⇒ outil absent");
    assert(!texteInstruction(pur.rapport.systemPrompt).includes(ANNONCE_FERMER_CONVERSATION), "chatOnly ⇒ pas d'annonce");
    const headless = await tour(ctx, "t-headless", scenario, { interactive: false });
    assert(headless.rapport.resultatsFermer[0].absent === true, "tour headless ⇒ outil absent");
    assert(!texteInstruction(headless.rapport.systemPrompt).includes(ANNONCE_FERMER_CONVERSATION), "headless ⇒ pas d'annonce");
    assert(pur.chunks.concat(headless.chunks).every((c) => c.kind !== "fermeture_demandee"), "aucun chunk hors tour interactif");
    console.log("OK: chatOnly et headless — outil absent, rien annoncé, rien émis");
  });
});
