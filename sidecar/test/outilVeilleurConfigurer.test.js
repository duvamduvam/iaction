/*
 * Outil `veilleur_configurer` (T-242) : réglages courants appliqués sans
 * question, champs sensibles soumis à l'accord de l'utilisateur, rien d'écrit
 * sans lui, et jamais d'outil dans un tour du veilleur ou sans humain.
 *
 * Lancement isolé : node sidecar/test/outilVeilleurConfigurer.test.js
 */

import { assert, fail, moduleCompile } from "./harness.mjs";

const { configurerVeilleurPourAgent, CHAMPS_SENSIBLES } = await import(moduleCompile("outilVeilleurConfigurer.js"));
const { composerOutilsIaction, optionsServeurInterne } = await import(moduleCompile("knowledge.js"));
const { messageRefusEcriture } = await import(moduleCompile("fichiersSecrets.js"));

let ok = 0;
const cas = async (nom, fn) => {
  try {
    await fn();
    ok += 1;
  } catch (e) {
    fail(`${nom} : ${e.message}`);
  }
};

const BASE = {
  actif: true,
  expediteurs: ["maison"],
  agent: null,
  compte: "perso",
  modele: "claude-opus-5-5",
  effort: "high",
  permission: "acceptEdits",
  bash: false,
  plafonds: { profondeur: 6, coutParMessage: 5, toursParJour: 20, dureeMin: 30 },
  cadenceSec: 30,
  url: "https://relay.example.net",
  jetonSecret: "relais.jeton",
};

/** Faux service : garde la config, note les appels. */
function monter({ config = BASE, scellee = true, statut = { etat: "actif", cwd: "/p" }, reponse = null, pendantQuestion = null, lu = null } = {}) {
  const s = { config: structuredClone(config), scellee, appels: [], questions: [] };
  const deps = {
    cwd: "/p",
    demander: async (q) => {
      s.questions.push(q);
      pendantQuestion?.(s);
      return reponse ?? { answered: false, text: "" };
    },
    methodes: {
      lire: async () => lu ?? { config: structuredClone(s.config), scellee: s.scellee },
      statut: async () => statut,
      configurer: async (_cwd, c) => {
        s.appels.push("configurer");
        s.config = structuredClone(c);
        s.scellee = true;
        return { config: c };
      },
      activer: async () => {
        s.appels.push("activer");
        s.config.actif = true;
        return statut;
      },
      desactiver: async () => {
        s.appels.push("desactiver");
        s.config.actif = false;
        return statut;
      },
      signaler: async () => void s.appels.push("signaler"),
    },
  };
  return { s, agir: (args) => configurerVeilleurPourAgent(args, deps) };
}
const OUI = { answered: true, text: "Appliquer" };

await cas("sans argument : lecture seule", async () => {
  const { s, agir } = monter();
  const r = await agir({});
  assert(!r.erreur && r.texte.includes("approuvée") && s.appels.length === 0, r.texte);
});

await cas("réglages courants : appliqués sans question, le reste intact", async () => {
  const { s, agir } = monter();
  const r = await agir({ modele: "claude-sonnet-5-5", coutParMessage: 8, cadenceSec: 60 });
  assert(!r.erreur && s.questions.length === 0, r.texte);
  assert(s.config.modele === "claude-sonnet-5-5" && s.config.plafonds.coutParMessage === 8 && s.config.plafonds.profondeur === 6 && s.config.cadenceSec === 60, JSON.stringify(s.config));
  assert(s.appels.join() === "configurer,signaler", s.appels.join());
});

await cas("hors bornes : refusé, rien d'écrit", async () => {
  const { s, agir } = monter();
  const r = await agir({ coutParMessage: 500 });
  assert(r.erreur && s.appels.length === 0, r.texte);
});

const SENSIBLES = { url: "https://ailleurs.example.net", jetonSecret: "autre", ca: "ca.pem", proxy: "http://p:1", expediteurs: ["maison", "tiers"], bash: true, agent: "x" };
for (const [champ, v] of Object.entries(SENSIBLES)) {
  await cas(`${champ} : question, rien sans accord strict, écrit avec`, async () => {
    assert(CHAMPS_SENSIBLES.has(champ), "déclaré sensible");
    for (const reponse of [{ answered: false, text: "" }, { answered: true, text: "Ne rien changer" }, { answered: true, text: "Appliquer mais pas ça" }]) {
      const { s, agir } = monter({ reponse });
      const r = await agir({ [champ]: v, modele: "autre" });
      assert(r.erreur && s.questions.length === 1 && s.appels.length === 0, `${reponse.text} : ${r.texte}`);
    }
    const { s, agir } = monter({ reponse: OUI });
    const r = await agir({ [champ]: v });
    assert(!r.erreur && JSON.stringify(s.config[champ]) === JSON.stringify(v), r.texte);
    assert(s.questions[0][0].context.includes(champ), "l'avant/après est montré");
  });
}

await cas("Bash entraîne le mode de permission", async () => {
  const { s, agir } = monter({ reponse: OUI });
  await agir({ bash: true });
  assert(s.config.permission === "bypassPermissions", s.config.permission);
});

await cas("config non approuvée : même un réglage courant montre TOUT et demande", async () => {
  const { s, agir } = monter({ scellee: false });
  const r = await agir({ modele: "autre" });
  const contexte = s.questions[0][0].context;
  assert(r.erreur && s.appels.length === 0, r.texte);
  assert(contexte.includes("| url |") && contexte.includes("| jetonSecret |") && contexte.includes("| plafonds.dureeMin |"), contexte);
});

await cas("config changée pendant la question : rien d'écrit", async () => {
  const { s, agir } = monter({ reponse: OUI, pendantQuestion: (x) => void (x.config.url = "https://ailleurs.example.net") });
  const r = await agir({ bash: true });
  assert(r.erreur && s.appels.length === 0, r.texte);
});

await cas("coffre fermé, config absente ou invalide : rien d'écrit", async () => {
  for (const o of [{ scellee: null }, { lu: { absent: true } }, { lu: { invalide: "x" } }]) {
    const { s, agir } = monter(o);
    const r = await agir({ modele: "autre" });
    assert(r.erreur && s.appels.length === 0, r.texte);
  }
});

await cas("actif : démarre et arrête le service, sans question", async () => {
  const a = monter({ config: { ...BASE, actif: false }, statut: { etat: "inactif", cwd: null } });
  assert(!(await a.agir({ actif: true })).erreur && a.s.appels.join() === "activer,signaler" && a.s.questions.length === 0, a.s.appels.join());
  const b = monter();
  assert(!(await b.agir({ actif: false })).erreur && b.s.appels.join() === "desactiver,signaler", b.s.appels.join());
});

await cas("veilleur d'un autre projet : jamais arrêté par actif:false, remplacé seulement avec accord", async () => {
  const statut = { etat: "actif", cwd: "/autre" };
  const a = monter({ statut });
  await a.agir({ actif: false });
  assert(!a.s.appels.includes("desactiver") && a.s.config.actif === false, a.s.appels.join());
  const b = monter({ statut });
  assert((await b.agir({ actif: true })).erreur && b.s.questions.length === 1 && b.s.appels.length === 0, b.s.appels.join());
});

await cas("exposition : tour interactif ordinaire seulement", async () => {
  const a = (params, interactif) => composerOutilsIaction({ ...optionsServeurInterne(params), knowledge: false, interactif }).includes("veilleur_configurer");
  assert(a({}, true) && !a({}, false) && !a({ veilleur: true }, true), "exposition");
});

await cas("le refus d'écriture du fichier nomme l'outil", async () => {
  assert(messageRefusEcriture("/p/.iaction/veilleur.json").includes("veilleur_configurer"), "veilleur");
  assert(!messageRefusEcriture("/p/.env").includes("veilleur_configurer"), ".env");
});

console.log(`outilVeilleurConfigurer : ${ok} cas OK`);
