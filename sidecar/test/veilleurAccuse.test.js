/*
 * Accusés de réception du veilleur (T-241, veilleurAccuse.ts) et point
 * d'arrivée lisible des pièces (T-244), avec des fakes (aucun réseau).
 *
 * Contrat de COMPATIBILITÉ figé ici : un émetteur qui n'annonce pas
 * `accuses: true` (pair 0.9.1) ne reçoit AUCUN accusé — un 0.9.1 lit le type
 * `accuse` comme invalide, le laisse en boîte et le relit à chaque relève. Et
 * l'en-tête d'une demande neuve ne gagne que le champ `accuses`, qu'un
 * `lireMessage` 0.9.1 ignore (il ne lit que les champs qu'il connaît).
 *
 * Lancement isolé : node sidecar/test/veilleurAccuse.test.js
 */

import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";

import { assert, fail, moduleCompile } from "./harness.mjs";

const { uneReleve } = await import(moduleCompile("veilleurCycle.js"));
const { serialiserMessage, lireMessage } = await import(moduleCompile("veilleurMessage.js"));
const { quotaDuTour, texteSuivi, fusionnerAccuse, heureLisible, raisonPartageable, ACCUSE_PEREMPTION_MS } = await import(moduleCompile("veilleurAccuse.js"));
const { relaisDemander, relaisReponse } = await import(moduleCompile("outilsRelaisVeilleur.js"));
const { creerMemoireFils } = await import(moduleCompile("veilleurFils.js"));
const { objetAssaini, nomDossierArrivee, creerDossierArrivee, ecrireRecu } = await import(moduleCompile("relaisFichiers.js"));
const { creerHistorique, chercherHistorique, formaterRecherche } = await import(moduleCompile("veilleurHistorique.js"));

let ok = 0;
const cas = async (nom, fn) => {
  try {
    await fn();
    ok += 1;
  } catch (e) {
    fail(`${nom} : ${e.message}`);
  }
};

const plafonds = { profondeur: 6, coutParMessage: 5, toursParJour: 100 };
const config = { expediteurs: ["maison"], plafonds };
const silence = () => {};
const MAINTENANT = Date.parse("2026-12-11T13:00:00Z");

/** Boîte du veilleur : fichiers { nom -> { de, contenu, deposeLe? } }, actions notées. */
function fausseBoite(fichiers) {
  const actions = [];
  const entree = (nom) => {
    const v = fichiers[nom];
    const octets = Buffer.isBuffer(v.contenu) ? v.contenu : Buffer.from(v.contenu, "utf8");
    return { nom, de: v.de, taille: octets.length, deposeLe: v.deposeLe ?? 1 };
  };
  return {
    actions,
    async listerRecus() {
      return Object.keys(fichiers).map(entree);
    },
    async telecharger(nom) {
      return (await this.telechargerBrut(nom)).toString("utf8");
    },
    async telechargerBrut(nom) {
      const v = fichiers[nom];
      return Buffer.isBuffer(v.contenu) ? v.contenu : Buffer.from(v.contenu, "utf8");
    },
    async deposer(dest, nom, contenu) {
      actions.push({ type: "deposer", dest, nom, contenu });
    },
    async deposerBrut(dest, nom, contenu) {
      actions.push({ type: "deposerBrut", dest, nom, contenu });
    },
    async supprimer(nom) {
      actions.push({ type: "supprimer", nom });
      delete fichiers[nom];
    },
  };
}

function fauxEtat() {
  const entrees = new Map();
  return {
    async idsTraites() {
      return [...entrees.keys()];
    },
    async statutDe(id) {
      return entrees.get(id)?.statut ?? null;
    },
    async marquerEnCours(m) {
      if (!entrees.has(m.id)) entrees.set(m.id, { ...m, statut: "en-cours" });
    },
    async preparerReponse(id, r) {
      const x = entrees.get(id);
      if (x && x.statut === "en-cours") x.reponse = r;
    },
    async marquerRepondu(id) {
      const x = entrees.get(id);
      if (!x) return;
      x.statut = "repondu";
      delete x.reponse;
    },
    async enCours() {
      return [...entrees.values()].filter((x) => x.statut === "en-cours").map((x) => ({ ...x }));
    },
    async toursAujourdhui() {
      return 0;
    },
    async incrementerTour() {},
    async suspension() {
      return null;
    },
    async suspendre() {},
    async lever() {},
  };
}

let seq = 0;
const nouvelId = () => `n${(seq += 1)}`;
const msg = (over = {}) => serialiserMessage({ fil: "f1", id: "m1", type: "demande", profondeur: 0, corps: "publie le site", ...over });
const deposes = (boite) =>
  boite.actions.filter((a) => a.type === "deposer").map((a) => ({ dest: a.dest, ...lireMessage(a.contenu).message }));
const accusesDe = (boite) => deposes(boite).filter((m) => m.type === "accuse");
const releve = (boite, over = {}) =>
  uneReleve({ boite, lancer: async () => ({ corps: "fait", coutUsd: 0.1 }), etat: fauxEtat(), journal: silence, config, nouvelId, maintenant: () => MAINTENANT, dejaSignales: new Set(), ...over });

// ---------------------------------------------------------------------------
// Compatibilité
// ---------------------------------------------------------------------------

await cas("compatibilité : un émetteur qui n'annonce pas les accusés (0.9.1) n'en reçoit AUCUN", async () => {
  const boite = fausseBoite({
    "msg-a.md": { de: "maison", contenu: msg({ id: "a", pieces: ["x.txt"] }), deposeLe: 1 },
    "a-x.txt": { de: "maison", contenu: Buffer.from("x") },
    "msg-b.md": { de: "maison", contenu: msg({ id: "b" }), deposeLe: 2 },
  });
  await releve(boite, {
    lancer: async (m) => (m.id === "a" ? { corps: "coupé", coutUsd: 0.1, interrompu: true } : { corps: "x", coutUsd: 0.1, quota: true }),
    recevoirPiece: async () => ({ chemin: "relais-recu/x/x.txt" }),
  });
  const types = deposes(boite).map((m) => m.type);
  assert(types.length === 2 && types.every((t) => t === "reponse"), `seules les réponses partent (reçu ${types})`);
});

await cas("compatibilité : la demande neuve n'ajoute que « accuses » à l'en-tête, relu sans refus", async () => {
  const texte = serialiserMessage({ fil: "f1", id: "d1", type: "demande", profondeur: 0, accuses: true, pieces: ["a.txt"], corps: "x" });
  const entete = parseYaml(texte.split("\n---\n")[0].slice(4));
  // Champs lus par un lireMessage 0.9.1 : fil, id, type, profondeur, en_reponse_a, pieces ; tout autre est ignoré.
  const connus091 = ["fil", "id", "type", "profondeur", "en_reponse_a", "pieces"];
  const nouveaux = Object.keys(entete).filter((k) => !connus091.includes(k));
  assert(nouveaux.join() === "accuses" && entete.type === "demande", `en-tête : ${JSON.stringify(entete)}`);
  const lu = lireMessage(texte).message;
  assert(lu.accuses === true && lu.type === "demande", "relu");
  assert(lireMessage(msg()).message.accuses === undefined, "absent : pas d'annonce");
});

await cas("accusé : en_reponse_a exigé, étape et date vérifiées", async () => {
  const base = { fil: "f1", id: "a1", type: "accuse", profondeur: 0, corps: "x" };
  assert("invalide" in lireMessage(serialiserMessage({ ...base, accuse: { etape: "recu", le: "2026-12-11T13:00:00Z" } })), "sans en_reponse_a");
  assert("invalide" in lireMessage(serialiserMessage({ ...base, enReponseA: "d1", accuse: { etape: "fini", le: "2026-12-11T13:00:00Z" } })), "étape inconnue");
  assert("invalide" in lireMessage(serialiserMessage({ ...base, enReponseA: "d1", accuse: { etape: "recu", le: "hier" } })), "date illisible");
  assert("invalide" in lireMessage(serialiserMessage({ ...base, enReponseA: "d1", accuse: { etape: "recu", le: "2026-12-11T13:00:00Z", rang: 3, file: 2 } })), "rang > file");
  const ok1 = lireMessage(serialiserMessage({ ...base, enReponseA: "d1", accuse: { etape: "lance", le: "2026-12-11T13:00:00Z", pieces: [{ nom: "a.txt", etat: "arrivee", chemin: "relais-recu/x/a.txt" }] } }));
  assert(ok1.message?.accuse?.pieces?.[0]?.etat === "arrivee", JSON.stringify(ok1));
});

// ---------------------------------------------------------------------------
// Veilleur
// ---------------------------------------------------------------------------

await cas("recu : un accusé par demande annoncée, avec son rang dans la file, une seule fois", async () => {
  const boite = fausseBoite({
    "msg-c.md": { de: "maison", contenu: msg({ id: "c", accuses: true }), deposeLe: 30 },
    "msg-a.md": { de: "maison", contenu: msg({ id: "a", accuses: true }), deposeLe: 10 },
    "msg-b.md": { de: "maison", contenu: msg({ id: "b" }), deposeLe: 20 },
  });
  const dejaSignales = new Set();
  const ordre = [];
  boite.deposer = ((d) => async (dest, nom, contenu) => (ordre.push(lireMessage(contenu).message), d.call(boite, dest, nom, contenu)))(boite.deposer);
  await releve(boite, { dejaSignales, lancer: async () => ({ corps: "ok", coutUsd: 0 }) });
  const recus = accusesDe(boite).filter((m) => m.accuse.etape === "recu");
  assert(recus.length === 2, `deux accusés recu (reçu ${recus.length})`);
  const a = recus.find((m) => m.enReponseA === "a");
  const c = recus.find((m) => m.enReponseA === "c");
  assert(a.accuse.rang === 1 && a.accuse.file === 3 && c.accuse.rang === 3 && c.accuse.file === 3, `rangs : ${JSON.stringify(recus.map((m) => m.accuse))}`);
  assert(a.dest === "maison" && a.fil === "f1" && a.accuse.le === new Date(MAINTENANT).toISOString(), "chez l'émetteur, fil et heure");
  assert(!a.corps.includes("publie"), `jamais le texte de la demande (reçu ${a.corps})`);
  // Tous les `recu` partent AVANT le premier tour.
  const premierLance = ordre.findIndex((m) => m.type === "accuse" && m.accuse.etape === "lance");
  assert(ordre.slice(0, premierLance).filter((m) => m.type === "accuse").length === 2, "recu avant tout tour");
  // Relève suivante, même processus : la demande encore en boîte n'est pas ré-accusée `recu`.
  const encore = fausseBoite({ "msg-a.md": { de: "maison", contenu: msg({ id: "a", accuses: true }) } });
  await releve(encore, { dejaSignales, lancer: async () => ({ corps: "ok", coutUsd: 0 }) });
  assert(accusesDe(encore).every((m) => m.accuse.etape !== "recu"), "recu une seule fois");
});

await cas("recu : une seule demande en attente = pas de rang ; demande déjà traitée = pas d'accusé", async () => {
  const boite = fausseBoite({ "msg-a.md": { de: "maison", contenu: msg({ id: "a", accuses: true }) } });
  await releve(boite);
  const recu = accusesDe(boite).find((m) => m.accuse.etape === "recu");
  assert(recu && recu.accuse.rang === undefined && recu.accuse.file === undefined, JSON.stringify(recu));
  const etat = fauxEtat();
  await etat.marquerEnCours({ id: "z", nom: "msg-z.md", de: "maison", fil: "f1", profondeur: 0 });
  await etat.marquerRepondu("z");
  const b2 = fausseBoite({ "msg-z.md": { de: "maison", contenu: msg({ id: "z", accuses: true }) } });
  await releve(b2, { etat });
  assert(accusesDe(b2).length === 0, "déjà répondu : rien");
});

await cas("lance : après la réception des pièces, avec le sort de chacune, avant le tour", async () => {
  const boite = fausseBoite({
    "msg-a.md": { de: "maison", contenu: msg({ id: "a", accuses: true, pieces: ["etude.md", ".env", "absente.txt"] }) },
    "a-etude.md": { de: "maison", contenu: Buffer.from("étude") },
    "a-.env": { de: "maison", contenu: Buffer.from("X=1") },
  });
  let vuAvantTour = null;
  await releve(boite, {
    recevoirPiece: async (_fil, nom) => (nom === ".env" ? { refus: "refusé : \".env\" ressemble à un secret" } : { chemin: "relais-recu/2026-12-11_publie-le-site/etude.md" }),
    lancer: async () => ((vuAvantTour = accusesDe(boite).map((m) => m.accuse.etape)), { corps: "ok", coutUsd: 0 }),
  });
  assert(vuAvantTour.join() === "recu,lance", `avant le tour : ${vuAvantTour}`);
  const lance = accusesDe(boite).find((m) => m.accuse.etape === "lance");
  const p = Object.fromEntries(lance.accuse.pieces.map((x) => [x.nom, x]));
  assert(p["etude.md"].etat === "arrivee" && p["etude.md"].chemin === "relais-recu/2026-12-11_publie-le-site/etude.md", JSON.stringify(p));
  assert(p[".env"].etat === "refusee" && p[".env"].raison.includes("secret"), "refus dit");
  assert(p["absente.txt"].etat === "refusee" && p["absente.txt"].raison === "absente de la boîte", "absente dite");
});

await cas("raison partageable : une erreur système ne fait pas sortir de chemin local", async () => {
  assert(raisonPartageable("écriture impossible (Error: EACCES: permission denied, open '/x/y')") === "écriture impossible", "écriture");
  assert(raisonPartageable("téléchargement impossible (Error: 500)") === "téléchargement impossible", "téléchargement");
  assert(raisonPartageable("absente de la boîte") === "absente de la boîte", "raison gardée");
});

await cas("interrompu / quota : accusés AVANT la réponse ; issue normale : aucun", async () => {
  for (const [issue, attendu] of [
    [{ corps: "Délai dépassé", coutUsd: 0.1, interrompu: true }, "interrompu"],
    [{ corps: "Échec du tour : You've hit your limit", coutUsd: 0, quota: true }, "quota"],
    [{ corps: "fait", coutUsd: 0.1 }, null],
  ]) {
    const boite = fausseBoite({ "msg-a.md": { de: "maison", contenu: msg({ id: "a", accuses: true }) } });
    await releve(boite, { lancer: async () => issue });
    const suite = deposes(boite).map((m) => (m.type === "accuse" ? m.accuse.etape : m.type));
    const voulu = ["recu", "lance", ...(attendu ? [attendu] : []), "reponse"].join();
    assert(suite.join() === voulu, `${attendu} : ${suite} (voulu ${voulu})`);
  }
});

await cas("quotaDuTour : erreur d'abonnement ou message de limite seul ; jamais une réponse qui parle de quota", async () => {
  assert(quotaDuTour("Claude AI usage limit reached", "") === true, "erreur d'abonnement");
  assert(quotaDuTour(undefined, "You've hit your limit · resets 3pm") === true, "résultat de limite seul");
  assert(quotaDuTour(undefined, "Le quota de tours est atteint, voici le rapport.") === false, "réponse qui parle de quota");
  assert(quotaDuTour("ECONNREFUSED", "") === false, "réseau");
});

await cas("accusé reçu par le veilleur : jamais exécuté ; gardé jeune, retiré si la réponse est là ou après 24 h", async () => {
  const accuse = (id, en) => serialiserMessage({ fil: "f9", id, type: "accuse", profondeur: 0, enReponseA: en, accuse: { etape: "recu", le: "2026-12-11T12:00:00Z" }, corps: "Accusé" });
  const boite = fausseBoite({
    "msg-jeune.md": { de: "maison", contenu: accuse("jeune", "q1"), deposeLe: MAINTENANT - 60_000 },
    "msg-vieux.md": { de: "maison", contenu: accuse("vieux", "q2"), deposeLe: MAINTENANT - ACCUSE_PEREMPTION_MS - 1 },
    "msg-remplace.md": { de: "maison", contenu: accuse("remplace", "q3"), deposeLe: MAINTENANT - 60_000 },
    "msg-rep.md": { de: "maison", contenu: serialiserMessage({ fil: "f9", id: "rep", type: "reponse", profondeur: 1, enReponseA: "q3", corps: "ok" }), deposeLe: MAINTENANT },
  });
  let lance = false;
  const bilan = await releve(boite, { lancer: async () => ((lance = true), { corps: "x", coutUsd: 0 }) });
  const supprimes = boite.actions.filter((a) => a.type === "supprimer").map((a) => a.nom).sort();
  assert(!lance, "aucun tour");
  assert(supprimes.join() === "msg-remplace.md,msg-vieux.md", `retirés : ${supprimes}`);
  assert(bilan.ignores.includes("jeune") && bilan.ignores.includes("rep"), `jeune et réponse laissés à l'outil (${bilan.ignores})`);
  assert(bilan.invalides.length === 0 && deposes(boite).length === 0, "ni invalide ni dépôt");
});

// ---------------------------------------------------------------------------
// Émetteur
// ---------------------------------------------------------------------------

const configEmetteur = {
  actif: false, expediteurs: ["bureau"], agent: null, compte: "perso", modele: "m", effort: "medium", permission: "acceptEdits", bash: false,
  plafonds: { profondeur: 6, coutParMessage: 5, toursParJour: 100, dureeMin: 20 }, cadenceSec: 30, url: "https://relay.example.net", jetonSecret: "relais.jeton",
};

function boiteEmetteur() {
  const recus = new Map();
  const deposes = [];
  return {
    recus,
    deposes,
    async listerRecus() {
      return [...recus.entries()].map(([nom, v]) => ({ nom, de: v.de }));
    },
    async telecharger(nom) {
      return recus.get(nom).contenu.toString("utf8");
    },
    async telechargerBrut(nom) {
      return recus.get(nom).contenu;
    },
    async deposer(dest, nom, contenu) {
      deposes.push({ dest, nom, contenu: Buffer.from(contenu) });
    },
    async deposerBrut(dest, nom, contenu) {
      deposes.push({ dest, nom, contenu });
    },
    async supprimer(nom) {
      recus.delete(nom);
    },
  };
}

async function monterEmetteur(over = {}) {
  const cwd = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "accuses-")));
  const boite = boiteEmetteur();
  let s = 0;
  const horloge = { t: MAINTENANT };
  const deps = {
    cwd,
    lireConfig: async () => ({ config: configEmetteur }),
    secrets: async () => ({ "relais.jeton": "JETON-0123456789ABCDEF" }),
    etatCoffre: () => "ouvert",
    client: () => boite,
    fils: creerMemoireFils(path.join(cwd, "..", `fils-${path.basename(cwd)}.json`), () => horloge.t),
    nouvelId: () => `id${(s += 1)}`,
    attendre: async (ms) => void (horloge.t += ms),
    maintenant: () => horloge.t,
    attenteMaxMin: 29,
    scelle: () => true,
    ...over,
  };
  return { boite, deps, horloge };
}

const accuseDe = (id, en, accuse, de = "bureau", fil = "id1") => [`msg-${id}.md`, { de, contenu: Buffer.from(serialiserMessage({ fil, id, type: "accuse", profondeur: 0, enReponseA: en, accuse, corps: "Accusé" })) }];

await cas("émetteur : la demande annonce les accusés", async () => {
  const { boite, deps } = await monterEmetteur();
  await relaisDemander({ destinataire: "bureau", consigne: "manifeste", attendreMin: 0 }, deps);
  assert(lireMessage(boite.deposes[0].contenu.toString()).message.accuses === true, "accuses: true");
});

await cas("relais_reponse : un accusé n'est jamais la réponse ; dernier état rendu, accusés retirés, état gardé", async () => {
  const { boite, deps, horloge } = await monterEmetteur();
  await relaisDemander({ destinataire: "bureau", consigne: "manifeste", attendreMin: 0 }, deps); // fil id1, demande id2
  const r0 = await relaisReponse({ fil: "id1" }, deps);
  assert(r0.texte.includes("Rien pour l'instant") && r0.texte.includes("pas encore relevée"), r0.texte);
  const recuLe = new Date(MAINTENANT + 2 * 60_000).toISOString();
  const lanceLe = new Date(MAINTENANT + 5 * 60_000).toISOString();
  boite.recus.set(...accuseDe("a1", "id2", { etape: "recu", le: recuLe, rang: 2, file: 3 }));
  boite.recus.set(...accuseDe("a2", "id2", { etape: "lance", le: lanceLe, pieces: [{ nom: "x.md", etat: "arrivee", chemin: "relais-recu/2026-12-11_manifeste/x.md" }] }));
  boite.recus.set(...accuseDe("a3", "id2", { etape: "recu", le: recuLe }, "pirate"));
  horloge.t += 6 * 60_000;
  const r1 = await relaisReponse({ fil: "id1" }, deps);
  const attendu = `relevée à ${heureLisible(recuLe)} (rang 2 sur 3), tour lancé à ${heureLisible(lanceLe)}, en cours`;
  assert(r1.texte.startsWith("Rien pour l'instant") && r1.texte.includes(attendu), `${r1.texte}\n(voulu ${attendu})`);
  assert(r1.texte.includes("relais-recu/2026-12-11_manifeste/x.md"), "pièce arrivée dite");
  assert(!boite.recus.has("msg-a1.md") && !boite.recus.has("msg-a2.md"), "accusés lus retirés");
  assert(boite.recus.has("msg-a3.md"), "accusé d'un autre studio laissé");
  // Plus d'accusé en boîte : l'état est gardé, pas « pas relevée ».
  horloge.t += 20 * 60_000;
  const r2 = await relaisReponse({ fil: "id1" }, deps);
  assert(r2.texte.includes(attendu) && !r2.texte.includes("pas relevée"), r2.texte);
  // La réponse arrive : elle est rendue (jamais un accusé à sa place).
  boite.recus.set(...accuseDe("a4", "id2", { etape: "interrompu", le: lanceLe }));
  boite.recus.set("msg-r.md", { de: "bureau", contenu: Buffer.from(serialiserMessage({ fil: "id1", id: "r", type: "reponse", profondeur: 1, enReponseA: "id2", corps: "le manifeste" })) });
  const r3 = await relaisReponse({ fil: "id1" }, deps);
  assert(r3.texte.startsWith("Réponse de") && r3.texte.includes("le manifeste") && !r3.texte.includes("Accusé"), r3.texte);
  assert(!boite.recus.has("msg-a4.md") && !boite.recus.has("msg-r.md"), "réponse et accusé retirés");
});

await cas("relais_reponse : aucun accusé après 10 min = silence dit (veilleur arrêté ou ancienne version)", async () => {
  const { deps, horloge } = await monterEmetteur();
  await relaisDemander({ destinataire: "bureau", consigne: "manifeste", attendreMin: 0 }, deps);
  horloge.t += 17 * 60_000;
  const r = await relaisReponse({ fil: "id1" }, deps);
  assert(r.texte.includes("pas relevée depuis 17 min") && r.texte.includes("ancienne version"), r.texte);
});

await cas("relais_demander : l'attente ne s'arrête pas sur un accusé ; délai dépassé = dernier état", async () => {
  const { boite, deps, horloge } = await monterEmetteur();
  const recuLe = new Date(MAINTENANT + 30_000).toISOString();
  let tours = 0;
  deps.attendre = async (ms) => {
    horloge.t += ms;
    tours += 1;
    if (tours === 1) boite.recus.set(...accuseDe("a1", "id2", { etape: "recu", le: recuLe }));
  };
  const r = await relaisDemander({ destinataire: "bureau", consigne: "manifeste", attendreMin: 1 }, deps);
  assert(r.texte.includes("Pas de réponse en 1 min") && r.texte.includes(`relevée à ${heureLisible(recuLe)}, en file d'attente`), r.texte);
  assert(!boite.recus.has("msg-a1.md"), "accusé retiré");
});

await cas("suivi : l'accusé le plus récent d'une étape l'emporte", async () => {
  let e = fusionnerAccuse(undefined, { etape: "recu", le: "2026-12-11T13:05:00Z", rang: 2, file: 2 });
  e = fusionnerAccuse(e, { etape: "recu", le: "2026-12-11T13:01:00Z", rang: 1, file: 4 });
  assert(e.recuLe === "2026-12-11T13:05:00Z" && e.rang === 2, JSON.stringify(e));
  const t = texteSuivi({ id: "d", deposeLe: 0, etat: fusionnerAccuse(e, { etape: "quota", le: "2026-12-11T13:09:00Z" }) }, 1);
  assert(t.includes("limite d'usage du destinataire atteinte"), t);
});

// ---------------------------------------------------------------------------
// T-244 : point d'arrivée lisible, historique des pièces
// ---------------------------------------------------------------------------

await cas("objet assaini : 1re ligne, ascii, minuscules, tirets, 40 au plus", async () => {
  assert(objetAssaini("\n# Étude : chaîne d'arrêt d'urgence — v2\nsuite") === "etude-chaine-d-arret-d-urgence-v2", objetAssaini("# Étude : chaîne d'arrêt d'urgence — v2"));
  assert(objetAssaini("../../etc/passwd") === "etc-passwd", "aucun chemin");
  assert(objetAssaini("   \n  ") === "sans-objet" && objetAssaini("??!!") === "sans-objet", "vide");
  assert(objetAssaini("x".repeat(30) + " " + "y".repeat(30)).length <= 40, "borné");
  assert(objetAssaini("Œuvre") === "oeuvre", "ligature");
  const nom = nomDossierArrivee("Manifeste", new Date(2026, 11, 9, 14, 2).getTime());
  assert(nom === "2026-12-09_manifeste", nom);
});

await cas("dossier d'arrivée : jamais réutilisé (-2, -3), règles de réception gardées", async () => {
  const d = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "arrivee-")));
  const a = await creerDossierArrivee(d, "2026-12-09_manifeste");
  const b = await creerDossierArrivee(d, "2026-12-09_manifeste");
  const c = await creerDossierArrivee(d, "2026-12-09_manifeste");
  assert(a === "2026-12-09_manifeste" && b === "2026-12-09_manifeste-2" && c === "2026-12-09_manifeste-3", `${a} ${b} ${c}`);
  const r1 = await ecrireRecu(d, a, "CLAUDE.md", Buffer.from("x"));
  const r2 = await ecrireRecu(d, a, ".env", Buffer.from("X=1"));
  const r3 = await ecrireRecu(d, a, "etude.md", Buffer.from("1"));
  const r4 = await ecrireRecu(d, a, "etude.md", Buffer.from("2"));
  assert(r1.relatif === path.join("relais-recu", a, "CLAUDE.md.recu"), `consigne renommée (${r1.relatif})`);
  assert("refus" in r2, "secret refusé");
  assert(r4.relatif === path.join("relais-recu", a, "etude-1.md") && (await fsp.readFile(path.join(d, r3.relatif), "utf8")) === "1", "pas d'écrasement");
  assert("refus" in (await creerDossierArrivee(d, "../dehors")), "nom non sûr refusé");
  // relais-recu en lien vers l'extérieur : refusé, rien n'est créé dehors.
  const e = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "arrivee-lien-")));
  const dehors = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "arrivee-dehors-")));
  await fsp.symlink(dehors, path.join(e, "relais-recu"), "dir");
  assert("refus" in (await creerDossierArrivee(e, "2026-12-09_x")), "lien hors projet refusé");
  assert((await fsp.readdir(dehors)).length === 0, "rien créé dehors");
});

await cas("historique : pièces notées sur la ligne recu ; recherche par nom de fichier rend l'emplacement", async () => {
  const dossier = await fsp.mkdtemp(path.join(os.tmpdir(), "historique-pieces-"));
  const chemin = path.join(dossier, "historique.jsonl");
  const historique = creerHistorique(chemin, silence, () => MAINTENANT);
  const boite = fausseBoite({
    "msg-a.md": { de: "maison", contenu: msg({ id: "a", pieces: ["etude-securite.md", "cle.pem"] }) },
    "a-etude-securite.md": { de: "maison", contenu: Buffer.from("étude") },
    "a-cle.pem": { de: "maison", contenu: Buffer.from("x") },
  });
  await releve(boite, {
    historique,
    recevoirPiece: async (_f, nom) => (nom === "cle.pem" ? { refus: "refusé : clé" } : { chemin: "relais-recu/2026-12-11_publie-le-site/etude-securite.md" }),
  });
  const r = await chercherHistorique(chemin, { query: "etude-securite" });
  assert(r.ok && r.messages.length === 1 && r.messages[0].id === "a", JSON.stringify(r));
  const texte = formaterRecherche(r, "etude-securite");
  assert(texte.includes("pièce : etude-securite.md → relais-recu/2026-12-11_publie-le-site/etude-securite.md"), texte);
  assert(texte.includes("pièce : cle.pem → refusée (refusé : clé)"), texte);
  const rien = await chercherHistorique(chemin, { query: "introuvable.pdf" });
  assert(rien.ok && rien.messages.length === 0, "pas de faux positif");
});

console.log(`veilleurAccuse : ${ok} cas OK`);
