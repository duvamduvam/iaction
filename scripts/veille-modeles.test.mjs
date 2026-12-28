/**
 * Tests de la veille des modèles de l'abonnement Claude (T-142, T-143).
 *
 * Aucun réseau ici : la comparaison de versions et l'extraction sur binaire
 * sont pures, testables sans toucher npm. Le cas qui compte est le dernier —
 * le VRAI dépôt : c'est lui qui aurait attrapé T-143, où la liste a vieilli
 * quatre jours sans que rien ne le dise.
 *
 * Lancement : node scripts/veille-modeles.test.mjs
 */

import { promises as fsp } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { extraireIdsBinaire, lireIdsListe, notifier, nouveautes } from "./veille-modeles.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let reussites = 0;
let echecs = 0;

function verifier(intitule, condition, detail = "") {
  if (condition) {
    reussites += 1;
    return;
  }
  echecs += 1;
  console.error(`ECHEC: ${intitule}${detail ? ` — ${detail}` : ""}`);
}

// ── nouveautes — le cas de l'énoncé ────────────────────────────────────────
{
  const liste = ["claude-fable-5-1", "claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"];
  const binaire = ["claude-opus-5-5", "claude-opus-4-8", "claude-fable-5", "claude-sonnet-5"];
  verifier(
    "seul opus-5-5 dépasse la liste",
    JSON.stringify(nouveautes(binaire, liste)) === JSON.stringify(["claude-opus-5-5"]),
    JSON.stringify(nouveautes(binaire, liste)),
  );
}

// ── nouveautes — famille absente de la liste : ignorée, pas signalée ──────
{
  const liste = ["claude-opus-5"];
  const binaire = ["claude-haiku-4-5"];
  verifier("une famille absente de la liste est ignorée", nouveautes(binaire, liste).length === 0);
}

// ── nouveautes — rien de neuf rend un tableau vide ─────────────────────────
{
  const liste = ["claude-opus-5", "claude-sonnet-5"];
  const binaire = ["claude-opus-5", "claude-sonnet-5", "claude-opus-4-8"];
  verifier("aucune nouveauté ne rend un tableau vide", nouveautes(binaire, liste).length === 0);
}

// ── extraireIdsBinaire — buffer synthétique, bruit inclus ──────────────────
{
  const texte = [
    "bruit avant claude-fable-5- suite du bruit",
    "encore claude-haiku-3-55 du bruit",
    "id daté claude-opus-4-20250514 à écarter",
    "claude-opus-5-5 un vrai id",
    "claude-sonnet-5 un autre vrai id",
  ].join("\n");
  const ids = extraireIdsBinaire(Buffer.from(texte, "latin1"));

  verifier("l'id tronqué n'est pas retenu", !ids.includes("claude-fable-5"));
  verifier("le faux mineur à deux chiffres n'est pas retenu", !ids.includes("claude-haiku-3-55"));
  verifier("l'id daté n'est pas retenu", !ids.some((id) => id.includes("20250514")));
  verifier("le vrai id avec mineur est retenu", ids.includes("claude-opus-5-5"));
  verifier("le vrai id sans mineur est retenu", ids.includes("claude-sonnet-5"));
  verifier("rien d'autre n'est inventé", ids.length === 2, JSON.stringify(ids));
}

// ── extraireIdsBinaire — chaînes collées (T-264, SDK 0.3.354) ──────────────
{
  const texte = "claude-sonnet-5-6original\nclaude-haiku-5-5us\nclaude-sonnet-4-5claude-opus-5-6claude-opus-4-8\nclaude-opus-4-20250514effort";
  const ids = extraireIdsBinaire(Buffer.from(texte, "latin1"));
  const attendus = ["claude-haiku-5-5", "claude-opus-4-8", "claude-opus-5-6", "claude-sonnet-4-5", "claude-sonnet-5-6"];
  verifier("les ids collés à leur voisin sont lus, l'id daté reste écarté", JSON.stringify(ids) === JSON.stringify(attendus), JSON.stringify(ids));
}

// ── lireIdsListe — extraction simple par regex ─────────────────────────────
{
  const source = `
export const MODELES_ABONNEMENT_CLAUDE: ModeleAbonnement[] = [
  { id: "claude-opus-5", contexte: 1_000_000 },
  { id: "claude-haiku-4-5", contexte: 200_000 },
];
`;
  const ids = lireIdsListe(source);
  verifier("les deux ids sont lus", ids.length === 2, JSON.stringify(ids));
  verifier("dans l'ordre du source", ids[0] === "claude-opus-5" && ids[1] === "claude-haiku-4-5");
}

// ── notifier — T-153 : notification système, jamais fatale, repli journalisé ─
{
  const appels = [];
  const journal = [];
  const deps = (sur) => ({
    plateforme: "linux",
    env: { PATH: "/usr/bin", XDG_RUNTIME_DIR: "/run/user/1000" },
    uid: 1000,
    executer: (cmd, args, opts) => {
      appels.push({ cmd, args, opts });
      if (sur) throw new Error(sur);
    },
    journaliser: (l) => journal.push(l),
  });

  verifier("Linux : notify-send part", notifier("claude-opus-5-5", deps()) === true && appels[0]?.cmd === "notify-send");
  verifier("le texte est passé à notify-send", appels[0]?.args.includes("claude-opus-5-5"));
  verifier(
    "le bus de session est reconstruit s'il manque",
    appels[0]?.opts.env.DBUS_SESSION_BUS_ADDRESS === "unix:path=/run/user/1000/bus",
    JSON.stringify(appels[0]?.opts.env),
  );

  appels.length = 0;
  const d = deps();
  d.env = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/autre" };
  notifier("x", d);
  verifier("un bus déjà posé n'est pas écrasé", appels[0]?.opts.env.DBUS_SESSION_BUS_ADDRESS === "unix:path=/tmp/autre");

  appels.length = 0;
  journal.length = 0;
  let leve = null;
  let retour;
  try {
    retour = notifier("claude-opus-5-5", deps("spawn notify-send ENOENT"));
  } catch (err) {
    leve = err;
  }
  verifier("un échec de notify-send ne lève jamais", leve === null, String(leve));
  verifier("l'échec rend false", retour === false);
  verifier(
    "l'échec est journalisé avec le texte complet",
    journal.length === 1 && journal[0].includes("ENOENT") && journal[0].includes("claude-opus-5-5"),
    JSON.stringify(journal),
  );

  appels.length = 0;
  journal.length = 0;
  const w = deps();
  w.plateforme = "win32";
  verifier("hors Linux : aucune commande lancée", notifier("claude-opus-5-5", w) === false && appels.length === 0);
  verifier(
    "hors Linux : repli journalisé avec le texte",
    journal.length === 1 && journal[0].includes("win32") && journal[0].includes("claude-opus-5-5"),
    JSON.stringify(journal),
  );
}

// ── le VRAI dépôt : la liste n'est jamais vide ──────────────────────────────
{
  const chemin = path.join(__dirname, "..", "ui", "src", "modelesAbonnementClaude.ts");
  const source = await fsp.readFile(chemin, "utf8");
  const ids = lireIdsListe(source);
  verifier("la liste du dépôt n'est pas vide", ids.length > 0, chemin);
  verifier("tous les ids commencent par claude-", ids.every((id) => id.startsWith("claude-")), JSON.stringify(ids));
}

console.log(`${reussites} réussite(s), ${echecs} échec(s)`);

if (echecs > 0) process.exitCode = 1;
