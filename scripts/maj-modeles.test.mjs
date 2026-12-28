/* T-265 — la mise à jour des modèles ne touche que le « courant », jamais l'histoire. */
import assert from "node:assert/strict";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appliquerTexte, PORTEURS, remplacements } from "./maj-modeles.mjs";

const racine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const r = { ancien: "claude-opus-5-6", nouveau: "claude-opus-5-10" };

assert.deepEqual(
  remplacements(["claude-opus-5-10", "claude-opus-5-9", "claude-autre-1"], ["claude-fable-5-2", "claude-opus-5-6"]),
  [r],
  "le plus récent de la famille, tri numérique ; famille non proposée ignorée",
);
assert.equal(
  appliquerTexte("x.ts", '"claude-opus-5-6" `claude-opus-5-6` "claude-opus-5-6[1m]" "claude-opus-5" "claude-opus-5-60"', r, "2027-01-01"),
  '"claude-opus-5-10" `claude-opus-5-10` "claude-opus-5-10[1m]" "claude-opus-5" "claude-opus-5-60"',
);

// Sur la vraie liste : si le fichier change de forme, on l'apprend ici et non le jour d'une sortie.
const fichier = "ui/src/modelesAbonnementClaude.ts";
const texte = await fsp.readFile(path.join(racine, fichier), "utf8");
const ancien = /id: "(claude-opus-[^"]+)"/.exec(texte)[1];
const apres = appliquerTexte(fichier, texte, { ancien, nouveau: "claude-opus-9" }, "2027-01-01");
assert.ok(apres.includes('id: "claude-opus-9"') && apres.includes(`{ id: "${ancien}", efforts: NIVEAUX_EFFORT }, // sorti le 2027-01-01`));
assert.ok(apres.includes(`\`${ancien}\` est sorti le 2027-01-01, remplacé par \`claude-opus-9\``));
for (const f of PORTEURS) await fsp.access(path.join(racine, f));
console.log("maj-modeles : tests passés");
