/*
 * Libellés lisibles des tâches de fond (sidecar/src/libellesTachesDeFond.ts) :
 * la description humaine de l'outil lanceur remplace la commande brute.
 *
 * Lancement isolé : node sidecar/test/libellesTachesDeFond.test.js
 */
import { lancer, assert, moduleCompile } from "./harness.mjs";

const { creerLibellesTachesDeFond, deriverLibelle, creerSuiviTachesDeFond } = await import(moduleCompile("libellesTachesDeFond.js"));

async function testBashDetache() {
  const l = creerLibellesTachesDeFond();
  l.noterOutil("toolu-1", "Bash", { command: "until ! systemctl …; tail -3 x", description: "  Attendre la fin\n de la fumée " });
  assert(l.libelle("t-1", "Fumée en cours") === "Fumée en cours", "avant relier : repli sur la description lisible du CLI");
  assert(l.relier("t-1", "toolu-1") === true, "relier rend true quand un libellé est connu");
  assert(l.libelle("t-1", "Fumée en cours") === "Attendre la fin de la fumée", "libellé aplati");
  console.log("OK: Bash détaché — description humaine");
}

async function testSansDescriptionNiSousAgent() {
  const l = creerLibellesTachesDeFond();
  l.noterOutil("toolu-2", "Bash", { command: "sleep 9" });
  assert(l.relier("t-2", "toolu-2") === true, "sans description, la commande connue permet de dériver");
  assert(l.resoudre("t-2", "sleep 9").source === "derive", "source dérivée");
  l.noterOutil("toolu-3", "Agent", { description: "Explorer" });
  assert(l.relier("t-3", "toolu-3") === false, "sous-agent : non touché");
  assert(l.relier("t-4", undefined) === false, "tool_use_id absent");
  assert(l.libelle("t-2", "sleep 9") === "Attente 9 s", "dérivé, pas la commande");
  assert(l.libelle("t-9", "Sauvegarde nocturne") === "Sauvegarde nocturne", "description CLI lisible conservée");
  console.log("OK: replis — sans description, sous-agent, sans lien");
}

async function testTronque() {
  const l = creerLibellesTachesDeFond();
  l.noterOutil("toolu-5", "Monitor", { description: "x".repeat(300) });
  l.relier("t-5", "toolu-5");
  const lib = l.libelle("t-5", "");
  assert(lib.length === 120 && lib.endsWith("…"), `tronqué à 120, reçu ${lib.length}`);
  console.log("OK: libellé tronqué");
}

async function testDeriver() {
  const cas = [
    ["while systemctl --user is-active -q fumee-s4b-0912c; do sleep 30; done; journalctl -u x | tail -10", "Attente de fumee-s4b-0912c"],
    ["until ! systemctl --user is-active -q mon.service ; tail -3 x", "Attente de mon.service"],
    ["sleep 300 && echo fini", "Attente 5 min"],
    ["sleep 90; ls", "Attente 2 min, puis ls"],
    ["cd /tmp && FOO=1 sudo npm run build --silent", "npm run build"],
    ["cd /a && env X=1 python3 -u scripts/exporter.py --tout", "python3 scripts/exporter.py"],
    ["/usr/bin/rsync -av src/ dest/", "rsync src/ dest/"],
    // Retour utilisateur du 2026-12-11 : « c in », « npm run » ne disaient rien.
    ["L=/tmp/x; for c in lint cliquet audit; do npm run $c > $L/$c.log 2>&1; echo \"$c: $?\"; done; npm run test -w ui > $L/ui.log", "npm run lint, cliquet, audit (+1 étape)"],
    ["until curl -sf http://localhost:8080/health; do sleep 5; done", "Attente : curl localhost:8080/health"],
    ["sleep 300 && git push origin master", "Attente 5 min, puis git push origin"],
    ["docker compose up -d && docker logs -f web | grep ERROR", "docker compose up (+1 étape)"],
    ["tail -f /var/log/" + "x".repeat(100), "tail " + "x".repeat(54) + "…"],
    ["", "Tâche de fond"],
  ];
  for (const [cmd, attendu] of cas) {
    const r = deriverLibelle(cmd);
    assert(r === attendu, `dérivé de « ${cmd.slice(0, 40)} » : attendu « ${attendu} », reçu « ${r} »`);
    assert(r.length <= 60, "60 caractères au plus");
  }
  console.log("OK: libellé dérivé de la commande");
}

async function testCliEstLaCommande() {
  const l = creerLibellesTachesDeFond();
  const cmd = "while systemctl --user is-active -q u-1; do sleep 30; done";
  l.noterOutil("toolu-7", "Bash", { command: cmd });
  l.relier("t-7", "toolu-7");
  assert(l.libelle("t-7", cmd) === "Attente de u-1", "description CLI = commande ⇒ dérivé");
  assert(l.resoudre("t-7", "cd /x && make").source === "derive", "CLI qui ressemble à du shell ⇒ dérivé");
  console.log("OK: description CLI qui est la commande");
}

async function testPersistanceEntreTours() {
  const emis = [];
  const tour1 = creerSuiviTachesDeFond((r) => emis.push(r));
  tour1.noterOutil("toolu-p", "Bash", { command: "x", description: "Surveiller la fumée" });
  tour1.demarree("t-p", "toolu-p");
  const tour2 = creerSuiviTachesDeFond((r) => emis.push(r));
  tour2.remplacer([{ task_id: "t-p", description: "while true; do sleep 1; done" }]);
  assert(tour2.liste()[0].description === "Surveiller la fumée", "libellé conservé au tour suivant");
  console.log("OK: persistance au-delà du tour");
}

await lancer("libellesTachesDeFond — libellés humains", testBashDetache, testSansDescriptionNiSousAgent, testTronque, testDeriver, testCliEstLaCommande, testPersistanceEntreTours);
