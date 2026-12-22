/**
 * Déclaration des outils du moteur neutre au modèle (OpenAI function-calling).
 *
 * Extrait de neutralAgent.ts (cliquet de taille) : table pure, sans logique.
 * L'outil `ask_user` (T-235) vit à part (neutralQuestion.ts) : il n'est exposé
 * qu'aux tours interactifs.
 */

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required: string[];
    };
  };
}

export const TOOLS: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Lit le contenu texte d'un fichier du projet (cap 256 Ko, refuse les fichiers binaires).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Chemin relatif au répertoire de travail" },
          maxBytes: { type: "number", description: "Octets max à lire (défaut et plafond 262144)" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_dir",
      description: "Liste les entrées d'un répertoire du projet (cap 500, dossiers d'abord puis alphabétique).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Chemin relatif, défaut '.'" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search",
      description:
        "Recherche une expression régulière dans les fichiers du projet (cap 100 résultats, ignore .git/node_modules/target/dist).",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Expression régulière JS" },
          path: { type: "string", description: "Dossier de départ, défaut '.'" },
          maxResults: { type: "number", description: "Plafonné à 100" },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_knowledge",
      description:
        "Recherche dans les connaissances du projet (index local d'embeddings) : renvoie les passages les plus proches de la requête — args: query, topK?.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Texte de la recherche" },
          topK: { type: "number", description: "Nombre de résultats (défaut 5, plafond 20)" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Écrit (remplace intégralement) le contenu d'un fichier. Écriture atomique.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Remplace une occurrence EXACTE (chaîne, pas regex) d'un texte par un autre dans un fichier.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          old_string: { type: "string" },
          new_string: { type: "string" },
        },
        required: ["path", "old_string", "new_string"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "bash",
      description: "Exécute une commande shell (sh -c) dans le répertoire de travail.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
          timeoutMs: { type: "number", description: "Défaut 30000, plafond 300000" },
        },
        required: ["command"],
      },
    },
  },
];
