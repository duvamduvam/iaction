/*
 * Outil MCP `veilleur_configurer` : l'agent lit et modifie la config du
 * veilleur du projet ouvert, sans renvoyer l'utilisateur au formulaire.
 *
 * Il passe par les MÊMES méthodes que l'interface (veilleurProtocole.ts) :
 * validation, scellé au coffre, écriture. Le fichier lui-même reste interdit
 * d'écriture aux agents (`estConfigVeilleur`).
 *
 * Deux régimes :
 * - réglages courants (modèle, effort, plafonds, cadence, actif) : appliqués
 *   tout de suite, dans les bornes de `validerConfig` ;
 * - ce qui décide où part le jeton, qui est écouté et ce qu'un message peut
 *   exécuter (CHAMPS_SENSIBLES), une config non approuvée, ou la prise de la
 *   place du veilleur d'un autre projet : un clic de l'utilisateur dans la
 *   conversation, avec l'avant/après sous les yeux. Sans ce clic, rien n'est écrit.
 *
 * Exposé aux tours INTERACTIFS d'un projet doté d'une config, jamais à un tour
 * du veilleur : un message reçu n'élargit pas son propre périmètre.
 */

import type { AskUserBridge } from "./askUser.js";
import { errMessage, isPlainObject } from "./base.js";
import type { EngineEmitter } from "./engine.js";
import * as journal from "./journal.js";
import { champsDifferents, permissionPour, validerConfig, type ConfigVeilleur } from "./veilleurConfig.js";

export const CHOIX_APPLIQUER = "Appliquer";
const CHOIX_REFUSER = "Ne rien changer";

/** Champs dont le changement demande le clic de l'utilisateur. */
export const CHAMPS_SENSIBLES: ReadonlySet<string> = new Set(["url", "jetonSecret", "ca", "proxy", "expediteurs", "bash", "permission", "agent"]);

const CHAMPS_PLAFONDS = ["profondeur", "coutParMessage", "toursParJour", "dureeMin"] as const;
const CHAMPS_SIMPLES = ["actif", "modele", "effort", "cadenceSec", "expediteurs", "agent", "bash", "url", "jetonSecret", "ca", "proxy"] as const;

export type ArgsConfigurer = Record<string, unknown>;

export interface ResultatConfigurer {
  texte: string;
  erreur: boolean;
}

/** Les méthodes `veilleur.*` utilisées ; chacune rend son `done` ou lève son `error`. */
export interface MethodesVeilleur {
  lire(cwd: string): Promise<Record<string, unknown>>;
  statut(): Promise<Record<string, unknown>>;
  configurer(cwd: string, config: ConfigVeilleur): Promise<Record<string, unknown>>;
  activer(cwd: string): Promise<Record<string, unknown>>;
  desactiver(): Promise<Record<string, unknown>>;
  /** L'interface relit la config affichée. */
  signaler(): Promise<void>;
}

export interface DepsConfigurer {
  cwd: string;
  demander: AskUserBridge;
  methodes?: MethodesVeilleur;
}

/** Appelle un gestionnaire du protocole et rend son `done` (ou lève son `error`). */
async function appeler(f: (emitter: EngineEmitter) => Promise<void>): Promise<Record<string, unknown>> {
  let rendu: Record<string, unknown> | null = null;
  let erreur: string | null = null;
  await f({
    chunk: () => {},
    done: (_id, data) => {
      rendu = isPlainObject(data) ? data : {};
    },
    error: (_id, message) => {
      erreur = message;
    },
  });
  if (erreur !== null) throw new Error(erreur);
  if (rendu === null) throw new Error("le service du veilleur n'a rien répondu");
  return rendu;
}

/** Import paresseux : veilleurProtocole.ts tire le moteur, qui tire knowledge.ts (cycle). */
async function methodesReelles(): Promise<MethodesVeilleur> {
  const p = await import("./veilleurProtocole.js");
  const id = "veilleur_configurer";
  return {
    lire: (cwd) => appeler((e) => p.handleVeilleurLire(id, { cwd }, e)),
    statut: () => appeler((e) => p.handleVeilleurStatut(id, e)),
    configurer: (cwd, config) => appeler((e) => p.handleVeilleurConfigurer(id, { cwd, config }, e)),
    activer: (cwd) => appeler((e) => p.handleVeilleurActiver(id, { cwd }, e)),
    desactiver: () => appeler((e) => p.handleVeilleurDesactiver(id, e)),
    signaler: () => p.signalerConfigModifiee(),
  };
}

/** Applique les champs fournis sur la config actuelle, puis valide. Pure. `ca`/`proxy` vides : retirés. */
export function fusionner(actuelle: ConfigVeilleur, args: ArgsConfigurer): { config: ConfigVeilleur } | { invalide: string } {
  const brut: Record<string, unknown> = { ...actuelle, plafonds: { ...actuelle.plafonds } };
  for (const c of CHAMPS_SIMPLES) if (args[c] !== undefined) brut[c] = args[c];
  for (const c of CHAMPS_PLAFONDS) if (args[c] !== undefined) (brut.plafonds as Record<string, unknown>)[c] = args[c];
  for (const c of ["ca", "proxy"]) if (brut[c] === "") delete brut[c];
  if (brut.agent === "") brut.agent = null;
  // Le mode de permission découle de Bash : jamais un réglage à part.
  if (typeof brut.bash === "boolean") brut.permission = permissionPour(brut.bash);
  return validerConfig(brut);
}

function valeur(c: ConfigVeilleur, champ: string): string {
  const [a, b] = champ.split(".");
  const v = (c as unknown as Record<string, unknown>)[a as string];
  const brute = b ? (v as Record<string, unknown>)[b] : v;
  return brute === undefined ? "(aucun)" : JSON.stringify(brute);
}

const code = (s: string) => `\`${s.replace(/[`|\r\n]/g, " ")}\``;

function tableau(avant: ConfigVeilleur | null, apres: ConfigVeilleur, champs: string[]): string {
  return [
    "| Réglage | Avant | Après |",
    "|---|---|---|",
    ...champs.map((c) => `| ${c} | ${avant ? code(valeur(avant, c)) : "inconnu"} | ${code(valeur(apres, c))} |`),
  ].join("\n");
}

function tousLesChamps(c: ConfigVeilleur): string[] {
  return Object.keys(c).flatMap((k) => (k === "plafonds" ? CHAMPS_PLAFONDS.map((p) => `plafonds.${p}`) : [k]));
}

function decrire(config: ConfigVeilleur, scellee: unknown, statut: Record<string, unknown>, cwd: string): string {
  const approbation = scellee === true ? "approuvée" : scellee === false ? "NON approuvée (modifiée hors d'IAction)" : "invérifiable (coffre fermé)";
  const service = statut.cwd === cwd ? `${String(statut.etat)}${statut.motif ? ` — ${String(statut.motif)}` : ""}` : "ne tourne pas pour ce projet";
  return `Config du veilleur : ${approbation}. Service : ${service}.\n${JSON.stringify(config, null, 2)}`;
}

async function executer(args: ArgsConfigurer, deps: DepsConfigurer): Promise<ResultatConfigurer> {
  const { cwd } = deps;
  const m = deps.methodes ?? (await methodesReelles());
  const lu = await m.lire(cwd);
  if (lu.absent === true) return { texte: "aucune config de veilleur dans ce projet : la première se crée dans la section « Veilleur »", erreur: true };
  if (typeof lu.invalide === "string") return { texte: `config actuelle invalide : ${lu.invalide}. Elle se refait dans la section « Veilleur »`, erreur: true };
  const actuelle = lu.config as ConfigVeilleur;
  const statut = await m.statut();

  const demande = [...CHAMPS_SIMPLES, ...CHAMPS_PLAFONDS].some((c) => args[c] !== undefined);
  if (!demande) return { texte: decrire(actuelle, lu.scellee, statut, cwd), erreur: false };
  if (lu.scellee === null) return { texte: "coffre fermé : l'utilisateur doit le déverrouiller (en-tête d'IAction) ; rien n'est modifié", erreur: true };

  const f = fusionner(actuelle, args);
  if ("invalide" in f) return { texte: `modification refusée : ${f.invalide} ; rien n'est modifié`, erreur: true };
  const voulue = f.config;

  // Non approuvée : le fichier n'est pas digne de confiance, tout ce qui serait scellé se montre.
  const approuvee = lu.scellee === true;
  const champs = approuvee ? champsDifferents(actuelle, voulue) : tousLesChamps(voulue);
  const autreProjet = typeof statut.cwd === "string" && statut.cwd !== cwd && statut.etat !== "inactif" ? statut.cwd : null;
  const prendLaPlace = args.actif === true && autreProjet !== null;
  const raisons = [
    ...(approuvee ? [] : ["La config actuelle a été modifiée hors d'IAction : appliquer approuve tout ce qui suit."]),
    ...(prendLaPlace ? [`Le veilleur de ${code(autreProjet)} s'arrêtera : un seul par poste.`] : []),
  ];
  if (raisons.length > 0 || champs.some((c) => CHAMPS_SENSIBLES.has(c))) {
    const avant = approuvee ? actuelle : ((lu.approuvee as ConfigVeilleur | null | undefined) ?? null);
    const r = await deps.demander([
      {
        question: "Appliquer ces réglages au veilleur du relais ?",
        header: "Veilleur",
        multiSelect: false,
        context: [...raisons, tableau(avant, voulue, champs)].join("\n\n"),
        options: [
          { label: CHOIX_APPLIQUER, description: "Enregistre et approuve cette config sur ce poste" },
          { label: CHOIX_REFUSER, description: "La config reste telle quelle" },
        ],
      },
    ]);
    // Égalité stricte : une réponse libre (« Appliquer mais… ») n'est pas un accord.
    if (!r.answered || r.text.trim() !== CHOIX_APPLIQUER) {
      return { texte: `Non appliqué : l'utilisateur n'a pas donné son accord.${r.text ? ` Réponse : ${r.text}` : ""}`, erreur: true };
    }
    // La question a pu durer : ce qui a été montré doit être encore ce qui est en place.
    const relu = await m.lire(cwd);
    if (relu.scellee !== lu.scellee || !relu.config || champsDifferents(actuelle, relu.config as ConfigVeilleur).length > 0) {
      return { texte: "la config a changé pendant la question : rien n'est modifié, relis-la et recommence", erreur: true };
    }
  }

  // `actif` ne s'écrit pas seul : activer/desactiver le posent ET agissent sur le service.
  const notes: string[] = [];
  const iciEnMarche = statut.cwd === cwd && statut.etat !== "inactif";
  const arreter = args.actif === false && iciEnMarche;
  const aEcrire = { ...voulue, actif: args.actif === true || arreter ? actuelle.actif : voulue.actif };
  try {
    if (!approuvee || champsDifferents(actuelle, aEcrire).length > 0) {
      const r = await m.configurer(cwd, aEcrire);
      if (typeof r.avertissement === "string") notes.push(r.avertissement);
    }
    if (args.actif === true || arreter) {
      try {
        const r = args.actif === true ? await m.activer(cwd) : await m.desactiver();
        if (typeof r.avertissement === "string") notes.push(r.avertissement);
      } catch (e) {
        return { texte: `Réglages enregistrés, mais ${args.actif === true ? "activation" : "arrêt"} impossible : ${errMessage(e)}`, erreur: true };
      }
    }
  } finally {
    await m.signaler();
  }
  journal.info("relais", "config du veilleur modifiée par l'agent de la conversation", { fields: { cwd, champs: champs.join(", ") || "aucun", actif: voulue.actif } });
  const apres = await m.lire(cwd);
  const etat = apres.config ? decrire(apres.config as ConfigVeilleur, apres.scellee, await m.statut(), cwd) : "relecture impossible";
  return { texte: [`Appliqué (${champs.join(", ") || "aucun réglage changé"}).`, ...notes.map((n) => `Réserve : ${n}`), etat].join("\n"), erreur: false };
}

/** Cœur de l'outil (testé sans SDK) : ne lève jamais. */
export async function configurerVeilleurPourAgent(args: ArgsConfigurer, deps: DepsConfigurer): Promise<ResultatConfigurer> {
  try {
    return await executer(args, deps);
  } catch (e) {
    const message = errMessage(e);
    journal.error("relais", "veilleur_configurer en échec", { fields: { cwd: deps.cwd, erreur: message } });
    return { texte: `config du veilleur non modifiée ou incomplète : ${message}`, erreur: true };
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Zod = any;

export function creerOutilVeilleurConfigurer(
  sdk: { tool: (nom: string, description: string, schema: never, gestionnaire: never) => unknown },
  z: Zod,
  deps: DepsConfigurer,
): unknown {
  return sdk.tool(
    "veilleur_configurer",
    "Lit ou modifie la config du veilleur du relais de ce projet (à utiliser au lieu d'écrire `.iaction/veilleur.json`, refusé). Sans argument : rend la config et l'état. Sinon, ne donner que les champs à changer. Adresse, secret, émetteurs, Bash, agent, proxy et autorité de certification : l'application demande elle-même l'accord de l'utilisateur ; le reste s'applique tout de suite",
    {
      actif: z.boolean().optional().describe("true : démarre le veilleur (et lève une suspension) ; false : l'arrête"),
      modele: z.string().optional().describe("Modèle Claude des tours : « opus », « sonnet », « haiku » ou « fable » pour toujours suivre le dernier de la famille, ou un identifiant complet pour le figer"),
      effort: z.string().optional().describe("Niveau d'effort des tours"),
      cadenceSec: z.number().optional().describe("Secondes entre deux relèves (10 à 600)"),
      profondeur: z.number().optional().describe("Allers-retours par fil (1 à 20)"),
      coutParMessage: z.number().optional().describe("Plafond de coût par message, en dollars (plus de 0, 50 au plus)"),
      toursParJour: z.number().optional().describe("Tours par jour (1 à 500)"),
      dureeMin: z.number().optional().describe("Durée maximale d'un tour, en minutes (1 à 120)"),
      expediteurs: z.array(z.string()).optional().describe("Liste COMPLÈTE des studios écoutés"),
      agent: z.string().optional().describe("Agent du projet ; chaîne vide = aucun"),
      bash: z.boolean().optional().describe("Bash permis dans les tours"),
      url: z.string().optional().describe("Adresse https du relais"),
      jetonSecret: z.string().optional().describe("NOM du secret du coffre, jamais le jeton"),
      ca: z.string().optional().describe("Fichier PEM de l'autorité de certification ; chaîne vide = retirer"),
      proxy: z.string().optional().describe("Proxy HTTPS ; chaîne vide = retirer"),
    } as never,
    (async (args: ArgsConfigurer) => {
      const r = await configurerVeilleurPourAgent(args, deps);
      return { content: [{ type: "text" as const, text: r.texte }], ...(r.erreur ? { isError: true } : {}) };
    }) as never,
  );
}
