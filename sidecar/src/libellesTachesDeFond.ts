/**
 * Libellés lisibles des tâches de fond.
 *
 * Constat du 2026-11-25 (capture) : le panneau « Tâches de fond » et la note
 * « en attente des rapports… » montraient la COMMANDE entière d'un `Bash`
 * détaché (`until ! systemctl … ; tail -3 …`), parfois deux fois la même :
 * illisible, et indiscernable. Le CLI met la commande dans la `description`
 * de `background_tasks_changed`, alors que l'appel d'outil qui a lancé la
 * tâche porte, lui, une description écrite pour un humain (« Attendre la fin
 * de la fumée »).
 *
 * Le lien : `task_started` donne le `tool_use_id` du lanceur ; le bloc
 * `tool_use` correspondant donne `input.description`. L'ordre entre
 * `task_started` et `background_tasks_changed` n'est pas garanti (le SDK le
 * dit), d'où `relier` qui rend `true` quand un libellé vient d'être connu
 * pour une tâche déjà listée : l'appelant réémet alors la liste.
 *
 * Les sous-agents (`Task`/`Agent`) ne sont pas touchés : leur description
 * de tâche EST déjà la leur, et l'UI s'en sert pour les retirer de la liste
 * des tâches de fond (tachesDeFondHorsSousAgents).
 */

import { isPlainObject } from "./base.js";
import * as journal from "./journal.js";
import { estLanceurSousAgent } from "./sousAgentsJournal.js";

const LONGUEUR_MAX = 120;
const LONGUEUR_DERIVE = 60;
/** Bornes FIFO des tables à l'échelle du processus (T-239). */
const ENTREES_MAX = 500;

export type SourceLibelle = "description" | "derive" | "cli";

/** Table bornée en FIFO : la plus ancienne entrée sort quand la borne est atteinte. */
function ajouterBorne<V>(table: Map<string, V>, cle: string, valeur: V): void {
  table.delete(cle);
  table.set(cle, valeur);
  if (table.size > ENTREES_MAX) table.delete(table.keys().next().value as string);
}

function tronquer(texte: string, max: number): string {
  return texte.length > max ? `${texte.slice(0, max - 1)}…` : texte;
}

/**
 * Programmes sans intérêt dont le segment entier est écarté : déplacements,
 * attentes, affichages et filtres de sortie (`… | tail -5` ne dit pas ce qui
 * tourne).
 */
const PROGRAMMES_IGNORES = new Set([
  "cd", "sleep", "export", "set", "source", ".", "echo", "printf", "true", "false", ":", "test", "[",
  "tail", "head", "grep", "cut", "tee", "wc", "sort", "uniq", "sed", "awk", "jq", "cat", "tr", "xargs", "rm", "mkdir",
]);
/** Enveloppes : on les saute et on lit le programme qu'elles lancent. */
const ENVELOPPES = new Set(["env", "sudo", "nohup", "time", "exec", "command", "nice", "timeout"]);
const MOTS_CONTROLE = new Set(["while", "until", "if", "do", "then", "else", "done", "fi", "!", "{", "}", "("]);
/** Outils à sous-commandes : le libellé garde deux mots (`npm run verif`, `git push origin`). */
const A_SOUS_COMMANDES = new Set([
  "npm", "npx", "pnpm", "yarn", "cargo", "git", "gh", "docker", "podman", "make", "uv", "pip", "systemctl",
  "journalctl", "kubectl", "ollama", "rsync", "ssh", "scp", "tauri",
]);

/** Retire les redirections (`> f`, `2>&1`, `< f`) d'un segment. */
function sansRedirections(segment: string): string {
  return segment.replace(/\s*\d*[<>]{1,2}&?\s*\S+/g, " ");
}

/** Argument lisible : guillemets retirés, chemin long réduit à son nom, URL sans schéma. */
function argLisible(arg: string): string {
  let a = arg.replace(/^["']|["']$/g, "").replace(/^https?:\/\//, "");
  if (!/^[\w.-]+:\d/.test(a) && a.includes("/") && a.length > 28) a = a.replace(/\/+$/, "").replace(/^.*\//, "");
  return a;
}

/** Libellé d'un segment de commande, ou `null` s'il ne dit rien d'utile. */
function libelleSegment(segment: string, boucle: { variable: string; valeurs: string[] } | null, ignorer = true): string | null {
  const mots = sansRedirections(segment).trim().split(" ").filter(Boolean);
  let i = 0;
  while (i < mots.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(mots[i]) || MOTS_CONTROLE.has(mots[i]) || ENVELOPPES.has(mots[i]))) i++;
  if (i >= mots.length) return null;
  const programme = mots[i].replace(/^.*\//, "");
  if (ignorer && PROGRAMMES_IGNORES.has(programme)) return null;
  const args = mots.slice(i + 1).filter((m) => !m.startsWith("-") && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(m));
  const garder = A_SOUS_COMMANDES.has(programme) ? 2 : 1;
  const parties = [programme, ...args.slice(0, garder).map(argLisible)];
  // Variable de boucle : `for c in lint test; do npm run $c` → « npm run lint, test ».
  let texte = parties.join(" ");
  if (boucle && boucle.valeurs.length > 0) {
    texte = texte.replace(new RegExp(`\\$\\{?${boucle.variable}\\}?`, "g"), boucle.valeurs.join(", "));
  }
  return texte;
}

/** Attente d'une unité systemd, d'un délai, ou d'une condition de boucle. */
function libelleAttente(cmd: string): string | null {
  const unite = /\bsystemctl\b[^;|&]*?\bis-(?:active|failed)\b\s+(?:-\S+\s+)*([\w@.:\\-]+)/.exec(cmd);
  if (unite) return `Attente de ${unite[1]}`;
  const veille = /^sleep\s+(\d+(?:\.\d+)?)([smhd]?)\s*(?:&&|;|$)/.exec(cmd);
  if (veille) {
    const suite = deriverEtapes(cmd.slice(veille[0].length), true, false);
    const delai = `Attente ${dureeLisible(Number(veille[1]), veille[2] || "s")}`;
    return suite ? `${delai}, puis ${suite}` : delai;
  }
  const condition = /^(?:while|until)\s+(?:!\s+)?([^;]+?)\s*;\s*do\b/.exec(cmd);
  if (condition) {
    const quoi = libelleSegment(condition[1], null);
    if (quoi) return `Attente : ${quoi}`;
  }
  return null;
}

/** Les étapes significatives d'une commande, résumées (« npm run lint (+2 étapes) »). */
function deriverEtapes(cmd: string, ignorer = true, repli = true): string | null {
  let boucle: { variable: string; valeurs: string[] } | null = null;
  const vus: string[] = [];
  for (const brut of cmd.split(/&&|\|\||;|\|/)) {
    const segment = brut.trim();
    const entete = /^for\s+(\w+)\s+in\s+(.*)$/.exec(segment);
    if (entete) {
      boucle = { variable: entete[1], valeurs: entete[2].split(" ").filter(Boolean).map(argLisible) };
      continue;
    }
    const l = libelleSegment(segment, boucle, ignorer);
    if (l && !vus.includes(l)) vus.push(l);
  }
  // Rien que des filtres (`tail -f journal`) : mieux vaut le filtre que rien.
  if (vus.length === 0) return ignorer && repli ? deriverEtapes(cmd, false) : null;
  return vus.length === 1 ? vus[0] : `${vus[0]} (+${vus.length - 1} étape${vus.length > 2 ? "s" : ""})`;
}

function dureeLisible(valeur: number, unite: string): string {
  const secondes = valeur * ({ s: 1, m: 60, h: 3600, d: 86400 }[unite] ?? 1);
  if (secondes < 60) return `${Math.round(secondes)} s`;
  if (secondes < 3600) return `${Math.round(secondes / 60)} min`;
  if (secondes < 86400) return `${Math.round(secondes / 3600)} h`;
  return `${Math.round(secondes / 86400)} j`;
}

/**
 * Libellé court et lisible tiré d'une commande shell, sans jamais la rendre
 * entière (T-239). Déterministe, sans effet de bord.
 */
export function deriverLibelle(commande: string): string {
  const cmd = commande.replace(/\s+/g, " ").trim();
  if (!cmd) return "Tâche de fond";
  return tronquer(libelleAttente(cmd) ?? deriverEtapes(cmd) ?? "Tâche de fond", LONGUEUR_DERIVE);
}

/** Vrai si un texte ressemble à du shell plutôt qu'à une phrase écrite pour un humain. */
export function ressembleAShell(texte: string): boolean {
  return /[;|&<>`]|\$\(|^\s*(?:until|while|for|if|cd|sudo|env|sleep|[A-Za-z_]\w*=)\b/.test(texte);
}

interface OutilNote {
  description?: string;
  commande?: string;
}

export interface LibellesTachesDeFond {
  /** Bloc `tool_use` vu : mémorise sa description humaine et sa commande. */
  noterOutil(toolUseId: string, toolName: string, input: unknown): void;
  /** `task_started` vu : relie la tâche à son lanceur. Rend true si un libellé meilleur que celui du CLI est désormais connu. */
  relier(taskId: string, toolUseId: string | undefined): boolean;
  /** Libellé à afficher pour une tâche (jamais une commande entière). */
  libelle(taskId: string, descriptionCli: string): string;
  /** Comme `libelle`, avec la provenance et les faits qui l'ont fixée (journal). */
  resoudre(taskId: string, descriptionCli: string): { libelle: string; source: SourceLibelle; toolUseId?: string; avecDescription: boolean };
}

/**
 * Les tables vivent à l'échelle du processus (bornées en FIFO) et non du tour :
 * une tâche lancée dans un tour précédent garde ainsi son libellé (T-239).
 * `creerLibellesTachesDeFond(partage)` : sans argument, un jeu de tables
 * neuf (tests) ; `creerTablesPartagees()` en fournit un durable.
 */
export interface TablesLibelles {
  parOutil: Map<string, OutilNote>;
  /** task_id → tool_use_id du lanceur. */
  parTache: Map<string, string>;
}
export function creerTablesPartagees(): TablesLibelles {
  return { parOutil: new Map(), parTache: new Map() };
}
const tablesProcessus = creerTablesPartagees();

export function creerLibellesTachesDeFond(tables: TablesLibelles = creerTablesPartagees()): LibellesTachesDeFond {
  const { parOutil, parTache } = tables;
  const resoudre: LibellesTachesDeFond["resoudre"] = (taskId, descriptionCli) => {
    const toolUseId = parTache.get(taskId);
    const note = toolUseId ? parOutil.get(toolUseId) : undefined;
    const avecDescription = Boolean(note?.description);
    if (note?.description) return { libelle: note.description, source: "description", toolUseId, avecDescription };
    const cli = descriptionCli.replace(/\s+/g, " ").trim();
    // Une description du CLI lisible reste prioritaire ; celle qui EST la commande passe par le dérivé.
    const estCommande = Boolean(cli) && (cli === note?.commande || ressembleAShell(cli));
    if (cli && !estCommande) return { libelle: tronquer(cli, LONGUEUR_MAX), source: "cli", toolUseId, avecDescription };
    const source = note?.commande ?? cli;
    if (!source) return { libelle: "", source: "cli", toolUseId, avecDescription };
    return { libelle: deriverLibelle(source), source: "derive", toolUseId, avecDescription };
  };
  return {
    noterOutil(toolUseId, toolName, input) {
      if (estLanceurSousAgent(toolName)) return;
      if (!input || typeof input !== "object") return;
      const { description, command } = input as { description?: unknown; command?: unknown };
      const propre = typeof description === "string" ? description.replace(/\s+/g, " ").trim() : "";
      const commande = typeof command === "string" ? command.replace(/\s+/g, " ").trim() : "";
      if (!propre && !commande) return;
      ajouterBorne(parOutil, toolUseId, {
        description: propre ? tronquer(propre, LONGUEUR_MAX) : undefined,
        commande: commande || undefined,
      });
    },
    relier(taskId, toolUseId) {
      if (!taskId || !toolUseId) return false;
      const note = parOutil.get(toolUseId);
      if (!note) return false;
      ajouterBorne(parTache, taskId, toolUseId);
      return true;
    },
    libelle: (taskId, descriptionCli) => resoudre(taskId, descriptionCli).libelle || descriptionCli,
    resoudre,
  };
}

export interface TacheDeFond {
  taskId: string;
  description: string;
}

export interface SuiviTachesDeFond {
  noterOutil: LibellesTachesDeFond["noterOutil"];
  /** `background_tasks_changed` : la liste entière est remplacée, puis émise. */
  remplacer(taches: unknown): void;
  /** `task_started` : libellé humain ; réémet si la tâche était déjà listée. */
  demarree(taskId: unknown, toolUseId: unknown): void;
  liste(): TacheDeFond[];
  resume(): { count: number; descriptions: string[] };
}

/** Tâches déjà journalisées (une ligne par tâche, pas par réémission). */
const tachesJournalisees = new Map<string, SourceLibelle>();

/** Liste des tâches de fond vivantes d'un tour ; les libellés survivent au tour (tables du processus). */
export function creerSuiviTachesDeFond(emettre: (r: { count: number; descriptions: string[] }) => void): SuiviTachesDeFond {
  const libelles = creerLibellesTachesDeFond(tablesProcessus);
  let vivantes: TacheDeFond[] = [];
  const brutCli = new Map<string, string>(); // description d'origine du CLI, pour re-résoudre sans repartir du libellé
  const resume = () => ({ count: vivantes.length, descriptions: vivantes.map((t) => t.description).filter(Boolean) });
  const resoudre = (taskId: string, descriptionCli: string): string => {
    const r = libelles.resoudre(taskId, descriptionCli);
    if (taskId && tachesJournalisees.get(taskId) !== r.source) {
      // Une ligne par tâche ; une seconde seulement si la source s'améliore (lien tardif).
      const amelioree = tachesJournalisees.has(taskId);
      ajouterBorne(tachesJournalisees, taskId, r.source);
      journal.info("claude", amelioree ? "tâche de fond : libellé amélioré" : "tâche de fond : libellé résolu", {
        fields: { taskId, toolUseId: r.toolUseId ?? "absent", descriptionAppel: r.avecDescription, source: r.source, libelle: r.libelle },
      });
    }
    return r.libelle || descriptionCli;
  };
  return {
    noterOutil: libelles.noterOutil,
    remplacer(taches) {
      vivantes = (Array.isArray(taches) ? taches : []).filter(isPlainObject).map((t) => {
        const taskId = typeof t.task_id === "string" ? t.task_id : "";
        const cli = typeof t.description === "string" ? t.description : "";
        ajouterBorne(brutCli, taskId, cli);
        return { taskId, description: resoudre(taskId, cli) };
      });
      emettre(resume());
    },
    demarree(taskId, toolUseId) {
      if (typeof taskId !== "string" || typeof toolUseId !== "string" || !libelles.relier(taskId, toolUseId)) return;
      const tache = vivantes.find((t) => t.taskId === taskId);
      if (!tache) return;
      tache.description = resoudre(taskId, brutCli.get(taskId) ?? "");
      emettre(resume());
    },
    liste: () => vivantes,
    resume,
  };
}
