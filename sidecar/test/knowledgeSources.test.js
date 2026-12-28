/*
 * Parcours récursif de `.iaction/connaissances/` (T-245) : un lien vers un
 * DOSSIER est suivi, les sous-dossiers ne livrent que du texte, les dossiers
 * cachés et les boucles de liens sont ignorés, les chemins restent ceux vus
 * depuis le projet (lien non résolu).
 *
 * Lancement isolé : node sidecar/test/knowledgeSources.test.js
 */

import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

import { lancer, assert, moduleCompile } from "./harness.mjs";

const { listerConnaissances } = await import(moduleCompile("knowledgeSources.js"));

async function testLienVersDossierSuivi() {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "iaction-ks-"));
  try {
    const conn = path.join(tmp, "projet", ".iaction", "connaissances");
    const ailleurs = path.join(tmp, "site");
    await fsp.mkdir(conn, { recursive: true });
    await fsp.mkdir(path.join(ailleurs, "section", ".cache"), { recursive: true });
    await fsp.mkdir(path.join(ailleurs, "node_modules"), { recursive: true });
    await fsp.writeFile(path.join(conn, "racine.md"), "a");
    await fsp.writeFile(path.join(conn, "notes.yaml"), "a"); // premier niveau : tout fichier, comme avant
    await fsp.writeFile(path.join(ailleurs, "page.mdx"), "a");
    await fsp.writeFile(path.join(ailleurs, "section", "sous.md"), "a");
    await fsp.writeFile(path.join(ailleurs, "section", "_category_.json"), "{}");
    await fsp.writeFile(path.join(ailleurs, "section", ".cache", "cache.md"), "a");
    await fsp.writeFile(path.join(ailleurs, "node_modules", "lisez.md"), "a");
    await fsp.symlink(ailleurs, path.join(conn, "site"));
    await fsp.symlink(ailleurs, path.join(ailleurs, "section", "boucle")); // boucle de liens
    await fsp.symlink(path.join(tmp, "absent"), path.join(conn, "casse")); // lien cassé

    const relatifs = (await listerConnaissances(conn)).map((p) => path.relative(conn, p).split(path.sep).join("/"));
    const attendus = ["notes.yaml", "racine.md", "site/page.mdx", "site/section/sous.md"];
    assert(
      JSON.stringify(relatifs) === JSON.stringify(attendus),
      `parcours inattendu : ${JSON.stringify(relatifs)} (attendu ${JSON.stringify(attendus)})`,
    );
    assert((await listerConnaissances(path.join(tmp, "nulle-part"))).length === 0, "dossier absent : liste vide attendue");
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

await lancer("parcours des connaissances", testLienVersDossierSuivi);
