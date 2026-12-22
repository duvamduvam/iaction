/*
 * Historique consultable du veilleur (T-232) : veilleurHistorique.ts et l'outil
 * `veilleur_historique` — ajout seul, objet, troncature à 64 Ko, écriture qui
 * échoue sans rien bloquer, recherche (mot-clé, casse, accents, depuis, fil,
 * 20 au plus, un résultat par message), dossier de sessions effectif.
 *
 * Lancement isolé : node sidecar/test/veilleurHistorique.test.js
 */

import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, fail, moduleCompile } from "./harness.mjs";

const H = await import(moduleCompile("veilleurHistorique.js"));
const { lireHistoriquePourAgent } = await import(moduleCompile("outilVeilleurHistorique.js"));
const { composerOutilsIaction, optionsServeurInterne } = await import(moduleCompile("knowledge.js"));

let ok = 0;
const cas = async (nom, fn) => {
  try {
    await fn();
    ok += 1;
  } catch (e) {
    fail(`${nom} : ${e.message}`);
  }
};

const tmp = async () => fsp.mkdtemp(path.join(os.tmpdir(), "veilleur-histo-"));
const lignesDe = async (chemin) =>
  (await fsp.readFile(chemin, "utf8")).split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));

/** Horloge manuelle : chaque appel avance d'une minute depuis `debut`. */
function horloge(debut = "2026-11-20T10:00:00.000Z") {
  let t = Date.parse(debut);
  return { maintenant: () => t, avancer: (ms) => (t += ms) };
}
const MIN = 60_000;
const JOUR = 24 * 60 * MIN;

await cas("ajout seul : une ligne par étape, objet = 1re ligne non vide, rien n'est réécrit", async () => {
  const chemin = path.join(await tmp(), "sous", "historique.jsonl");
  const h = H.creerHistorique(chemin, () => {}, horloge().maintenant);
  const demande = "\n\n   Publie le site  \nsecond paragraphe";
  await h.noter({ etape: "recu", id: "m1", fil: "f1", de: "maison", demande, texte: demande });
  const avant = await fsp.readFile(chemin, "utf8");
  await h.noter({ etape: "lance", id: "m1", fil: "f1", de: "maison", demande, sessionId: "s-1", compte: "perso", dossierSessions: "/dossier/sessions" });
  await h.noter({ etape: "termine", id: "m1", fil: "f1", de: "maison", demande, texte: "fait", statut: "repondu", coutUsd: 0.42 });
  const l = await lignesDe(chemin);
  assert(l.length === 3 && l.map((x) => x.etape).join() === "recu,lance,termine", `étapes : ${JSON.stringify(l.map((x) => x.etape))}`);
  assert((await fsp.readFile(chemin, "utf8")).startsWith(avant), "les lignes précédentes ne sont pas touchées");
  assert(l[0].objet === "Publie le site" && l[0].texte === demande && l[0].le === "2026-11-20T10:00:00.000Z", "recu : objet, texte, date");
  assert(l[1].sessionId === "s-1" && l[1].compte === "perso" && l[1].dossierSessions === "/dossier/sessions" && l[1].texte === undefined, "lance : session, compte, dossier, sans texte");
  assert(l[2].texte === "fait" && l[2].statut === "repondu" && l[2].coutUsd === 0.42 && l[2].fil === "f1" && l[2].de === "maison", "termine");
});

await cas("objet : 120 caractères au plus (points de code), sans couper un caractère", async () => {
  const long = `${"é".repeat(150)}\nsuite`;
  const o = H.objetDe(long);
  assert(Array.from(o).length === 120 && o.endsWith("…"), `longueur ${Array.from(o).length}`);
  assert(H.objetDe("court") === "court" && H.objetDe("  \n \n") === "", "court et vide");
  assert(H.objetDe("😀".repeat(200)).length > 0 && !H.objetDe("😀".repeat(200)).includes("�"), "emoji intacts");
});

await cas("troncature à 64 Ko : coupée sur un caractère, marquée tronquée", async () => {
  const chemin = path.join(await tmp(), "h.jsonl");
  const h = H.creerHistorique(chemin);
  const gros = "é".repeat(50_000); // 100 000 octets
  await h.noter({ etape: "recu", id: "m1", fil: "f", de: "maison", demande: gros, texte: gros });
  await h.noter({ etape: "termine", id: "m1", fil: "f", de: "maison", demande: gros, texte: "petit", statut: "repondu" });
  const [a, b] = await lignesDe(chemin);
  assert(a.tronque === true, "marqué");
  const octets = Buffer.byteLength(a.texte, "utf8");
  assert(octets <= 64 * 1024 && octets > 64 * 1024 - 4 && !a.texte.includes("�"), `${octets} octets, caractères entiers`);
  assert(b.tronque === undefined && b.texte === "petit", "un texte court n'est pas marqué");
  const t = H.borner("a".repeat(65_536));
  assert(t.tronque === false, "exactement 64 Ko : entier");
  assert(H.borner("a".repeat(65_537)).tronque === true, "un octet de plus : tronqué");
});

await cas("écriture qui échoue : ligne warn au journal, jamais d'exception", async () => {
  const dossier = await tmp();
  const fichier = path.join(dossier, "occupe");
  await fsp.writeFile(fichier, "x");
  const lignes = [];
  const h = H.creerHistorique(path.join(fichier, "sous", "historique.jsonl"), (n, m, c) => lignes.push({ n, m, c }));
  await h.noter({ etape: "recu", id: "m1", fil: "f1", de: "maison", demande: "x", texte: "x" }); // ne doit pas lever
  assert(lignes.length === 1 && lignes[0].n === "warn" && lignes[0].c.id === "m1" && lignes[0].c.etape === "recu", `journal : ${JSON.stringify(lignes)}`);
  // Un journal qui lève ne change rien non plus.
  const h2 = H.creerHistorique(path.join(fichier, "sous", "h.jsonl"), () => {
    throw new Error("journal cassé");
  });
  await h2.noter({ etape: "recu", id: "m2", fil: "f1", de: "maison", demande: "x" });
});

await cas("dossier de sessions effectif : variable de l'appli, sinon ~/.claude ; blanc = absent", async () => {
  assert(H.dossierSessionsEffectif({ CLAUDE_CONFIG_DIR: "/dossier/ailleurs" }, "/maison") === "/dossier/ailleurs", "variable posée");
  assert(H.dossierSessionsEffectif({}, "/maison") === path.join("/maison", ".claude"), "repli ~/.claude");
  assert(H.dossierSessionsEffectif({ CLAUDE_CONFIG_DIR: "  " }, "/maison") === path.join("/maison", ".claude"), "valeur blanche");
});

/** Jeu de trois messages sur trois jours, deux fils. */
async function jeu() {
  const chemin = path.join(await tmp(), "h.jsonl");
  const t = horloge("2026-11-18T09:00:00.000Z");
  const h = H.creerHistorique(chemin, () => {}, t.maintenant);
  const msg = async (id, fil, demande, reponse, statut = "repondu") => {
    await h.noter({ etape: "recu", id, fil, de: "maison", demande, texte: demande });
    t.avancer(MIN);
    await h.noter({ etape: "lance", id, fil, de: "maison", demande, sessionId: `s-${id}`, compte: "perso", dossierSessions: "/dossier/sessions" });
    t.avancer(MIN);
    await h.noter({ etape: "termine", id, fil, de: "maison", demande, texte: reponse, statut, coutUsd: 0.5 });
    t.avancer(JOUR);
  };
  await msg("m1", "f-site", "Publie le site\nvérifie la CI", "Site publié, CI verte");
  await msg("m2", "f-radio", "Règle l'ÉMISSION radio de ce soir", "Émission réglée");
  await msg("m3", "f-site", "Relis la page d'accueil", "Réponse retenue : elle contenait un secret", "retenu");
  return chemin;
}

await cas("recherche : une entrée par message, dernière étape connue, extrait autour de la correspondance", async () => {
  const chemin = await jeu();
  const r = await H.chercherHistorique(chemin, { query: "ci verte" });
  assert(r.ok && r.messages.length === 1, JSON.stringify(r));
  const m = r.messages[0];
  assert(m.id === "m1" && m.etape === "termine" && m.statut === "repondu" && m.sessionId === "s-m1" && m.coutUsd === 0.5, JSON.stringify(m));
  assert(m.dossierSessions === "/dossier/sessions" && m.compte === "perso" && m.fil === "f-site" && m.objet === "Publie le site", "champs fusionnés");
  const texte = H.formaterRecherche(r, "ci verte");
  assert(texte.includes("[réponse] Site publié, CI verte") && texte.includes("s-m1") && texte.includes("/dossier/sessions"), texte);
});

await cas("recherche : insensible à la casse et aux accents, dans l'objet comme dans les textes", async () => {
  const chemin = await jeu();
  for (const q of ["emission", "ÉMISSION", "emIssion RADIO", "emission reglee"]) {
    const r = await H.chercherHistorique(chemin, { query: q });
    assert(r.ok && r.messages.length === 1 && r.messages[0].id === "m2", `« ${q} » : ${JSON.stringify(r.messages?.map((x) => x.id))}`);
  }
  const accent = await H.chercherHistorique(chemin, { query: "vérifie" });
  assert(accent.messages.length === 1 && accent.messages[0].id === "m1", "accent côté requête");
  const sans = await H.chercherHistorique(chemin, { query: "introuvable-zzz" });
  assert(sans.ok && sans.messages.length === 0, "aucune correspondance");
  assert(H.formaterRecherche(sans, "introuvable-zzz").startsWith("Aucun message"), "message lisible");
});

await cas("recherche : filtre par fil et par date, du plus récent au plus ancien", async () => {
  const chemin = await jeu();
  const tous = await H.chercherHistorique(chemin, {});
  assert(tous.messages.map((x) => x.id).join() === "m3,m2,m1", `ordre : ${tous.messages.map((x) => x.id)}`);
  const site = await H.chercherHistorique(chemin, { fil: "f-site" });
  assert(site.messages.map((x) => x.id).join() === "m3,m1", `fil : ${site.messages.map((x) => x.id)}`);
  const depuis = await H.chercherHistorique(chemin, { depuis: "2026-11-19" });
  assert(depuis.messages.map((x) => x.id).join() === "m3,m2", `depuis : ${depuis.messages.map((x) => x.id)}`);
  const combine = await H.chercherHistorique(chemin, { depuis: "2026-11-19", fil: "f-site", query: "accueil" });
  assert(combine.messages.map((x) => x.id).join() === "m3", "filtres combinés");
  const mauvais = await H.chercherHistorique(chemin, { depuis: "pas une date" });
  assert(mauvais.ok === false && mauvais.message.includes("depuis"), "date illisible refusée");
});

await cas("recherche : 20 résultats au plus ; fichier absent ; lignes illisibles sautées et comptées", async () => {
  const dossier = await tmp();
  const chemin = path.join(dossier, "h.jsonl");
  const t = horloge();
  const h = H.creerHistorique(chemin, () => {}, t.maintenant);
  for (let i = 0; i < 25; i += 1) {
    await h.noter({ etape: "recu", id: `m${i}`, fil: "f", de: "maison", demande: `tâche numéro ${i}`, texte: `tâche numéro ${i}` });
    t.avancer(MIN);
  }
  await fsp.appendFile(chemin, "{pas du json\n[1,2]\n{\"id\":\"x\"}\n");
  const r = await H.chercherHistorique(chemin, { query: "tache" });
  assert(r.messages.length === 20 && r.total === 25 && r.illisibles === 3, `${r.messages.length}/${r.total}/${r.illisibles}`);
  assert(r.messages[0].id === "m24" && r.messages[19].id === "m5", "les 20 plus récents");
  const texte = H.formaterRecherche(r, "tache");
  assert(texte.includes("20 plus récents sur 25") && texte.includes("3 ligne(s) illisible(s)"), texte.slice(0, 200));
  const absent = await H.chercherHistorique(path.join(dossier, "nexiste-pas.jsonl"), { query: "x" });
  assert(absent.ok && absent.messages.length === 0 && H.formaterRecherche(absent, "x").includes("Aucun historique"), "fichier absent : pas une panne");
});

await cas("outil : lecture seule, erreur lisible sur une date fausse, tronqué signalé", async () => {
  const chemin = await jeu();
  const avant = await fsp.readFile(chemin, "utf8");
  const bon = await lireHistoriquePourAgent({ query: "accueil", fil: "f-site" }, chemin);
  assert(!bon.erreur && bon.texte.includes("Relis la page d'accueil"), bon.texte);
  const faux = await lireHistoriquePourAgent({ depuis: "demain-ish" }, chemin);
  assert(faux.erreur === true, "date fausse = erreur");
  assert((await fsp.readFile(chemin, "utf8")) === avant, "aucune écriture");
  // Une lecture impossible (un dossier à la place du fichier) rend une erreur, sans lever.
  const dossier = await tmp();
  const casse = await lireHistoriquePourAgent({ query: "x" }, dossier);
  assert(casse.erreur === true, "lecture impossible : isError");
  // Un texte tronqué est dit tel quel dans l'extrait.
  const t = path.join(await tmp(), "h.jsonl");
  const h = H.creerHistorique(t);
  const gros = `début mot-rare ${"x".repeat(70_000)}`;
  await h.noter({ etape: "recu", id: "g", fil: "f", de: "maison", demande: gros, texte: gros });
  const r = await lireHistoriquePourAgent({ query: "mot-rare" }, t);
  assert(r.texte.includes("[demande, tronquée]"), r.texte);
});

await cas("l'outil est exposé à tout tour SAUF celui du veilleur", async () => {
  const veilleur = composerOutilsIaction({ ...optionsServeurInterne({ veilleur: true }), knowledge: false });
  const normal = composerOutilsIaction({ ...optionsServeurInterne({}), knowledge: false });
  assert(!veilleur.includes("veilleur_historique") && normal.includes("veilleur_historique"), `${veilleur} / ${normal}`);
});

console.log(`veilleurHistorique : ${ok} cas OK`);
