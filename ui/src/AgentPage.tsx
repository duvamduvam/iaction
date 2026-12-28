/*
 * Page « Projets » : conversation agentique Claude (Agent SDK) dans le
 * répertoire d'un projet déclaré (registre géré dans la page
 * Configuration, voir projectAdmin.ts/useProjects.ts), avec validation des
 * actions (Edit/Write/Bash…) avant application. Réutilise les patterns de
 * streaming/style de ChatPage.tsx (bulles néon, curseur clignotant,
 * auto-scroll) et les tokens de theme.css.
 *
 * Modèle de données : un tour utilisateur est un simple message ; un tour
 * assistant est une séquence ordonnée de blocs (texte / raisonnement / appel
 * d'outil), car le SDK peut entrelacer texte, réflexion et outils au sein
 * d'un même tour — l'ordre d'arrivée des chunks doit être préservé à
 * l'affichage.
 *
 * État par projet : la conversation (turns), le sessionId SDK, les fichiers
 * ouverts/onglets — tout est gardé dans une Map en mémoire (project id →
 * état). Changer de projet bascule vers son état mémorisé (ou un état
 * vierge) ; interdit pendant un run en cours (sélecteur désactivé).
 * L'arborescence (FileTree) suit simplement `cwd`, dérivé du projet
 * sélectionné — pas besoin de la garder dans la Map, FileTree se recharge
 * déjà tout seul sur `rootPath`.
 *
 * Persistance (Lot 3) : la Map ci-dessus est mise en miroir sur disque, clé
 * `project-conversations` (voir stateClient.ts), au format
 * `{[projectId]: {turns, sessionId, openFilePaths, activeTab, updatedAt}}` —
 * seuls les CHEMINS des fichiers ouverts sont persistés, jamais leur
 * contenu ; à la restauration ils sont rechargés paresseusement (au moment
 * où leur onglet devient actif, pas tous d'un coup — voir
 * `pendingLazyLoadsRef`/`triggerLazyLoad`). Chargement au montage une seule
 * fois (StrictMode-safe, même famille de pattern que useProviders/
 * useProjects) ; sauvegarde débouncée (~1,5 s) après chaque changement
 * pertinent, plus une sauvegarde immédiate en fin de tour. Bornes : 200
 * derniers tours par projet ; un tour encore `streaming` n'est jamais
 * sérialisé tel quel (filtré par `buildPersistedEntry`) ; l'entrée d'un
 * projet supprimé du registre est nettoyée au chargement.
 *
 * Sélection externe (palette Ctrl+Maj+P, voir CommandPalette.tsx/App.tsx) :
 * cette page garde la pleine propriété de `selectedProjectId` (pas de
 * lifting dans App — voir le commentaire d'architecture en tête de
 * CommandPalette.tsx) et expose seulement `requestSelectProject` via un
 * `ref` impératif (`AgentPageHandle`).
 *
 * Panneau latéral « zen » : toute la configuration (projet/LLM/fichiers/
 * connaissances/MCP) vit dans un panneau gauche à sections dépliantes (voir
 * SidebarSection.tsx), la zone principale ne gardant que les onglets
 * Conversation/fichiers. Deux fonctionnalités v1 y vivent :
 *  - Connaissances : documents épinglés par projet (persistés comme la
 *    conversation, clé `project-knowledge`), REJOINTS par les fichiers du
 *    dossier `.iaction/connaissances/` du projet (« Automatiques », listés à
 *    chaque changement de projet, best effort — dossier absent = liste vide)
 *    — les deux origines sont injectées en préambule du texte réellement
 *    ENVOYÉ au premier tour d'une session seulement (dédoublonnées par
 *    chemin, voir `injectedKnowledge`/`dedupDocsByPath`) — le texte AFFICHÉ
 *    dans la transcription reste le texte original de l'utilisateur (voir
 *    `AgentTurn.displayContent` vs `content`, et `buildKnowledgeBlock`). Un
 *    troisième groupe « Détectées » (CLAUDE.md, `.claude/memory/*.md`) est
 *    purement informatif dans le panneau — jamais injecté d'office.
 *  - MCP : lecture seule de `.mcp.json` à la racine du projet, plus un
 *    compteur d'appels par serveur déduit des chunks `tool_use` dont le nom
 *    commence par `mcp__` (remis à zéro à la nouvelle session).
 *
 * Sélecteur d'agent (étude docs/etude-orchestration.md, phase O2) : dans la
 * section « LLM », choisir un agent déclaré (`agents.list`, voir
 * orchestrationClient.ts) préconfigure moteur/modèle/mode de permission et
 * arme ses instructions (systemPrompt Claude, ou message `system` en tête
 * côté moteur neutre) + `maxTurns` pour les tours suivants — champs
 * appliqués verrouillés tant que l'agent reste sélectionné. La sélection
 * (nom+portée seulement, pas la configuration recopiée) est PAR SESSION,
 * persistée comme `engine` (voir `ProjectSession.selectedAgent`) ; elle se
 * résout dynamiquement contre la liste vivante d'agents (`projectAgents`) —
 * un agent introuvable (supprimé, ou liste pas encore chargée) retombe sur
 * « Aucun (manuel) » silencieusement, jamais une erreur bloquante. Portée
 * knowledge/tools/mcp de l'agent : hors périmètre O2, non exploitée ici.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent } from "react";
import { archiverFilsDistants } from "./filsDistantsClient";
import { openExternal, useApps } from "./appsAdmin";
import { chargerProjets, IO_ETAT, retirerProjet, sauverProjet } from "./etatEclate";
import { ouvrirReference, type ForcageOuverture } from "./refFichier";
import {
  AttachmentPickerButton,
  AttachmentTray,
  clipboardHasImage,
  collerImageDuPressePapierNatif,
  filesFromClipboard,
  filesFromDrop,
  useAttachmentDraft,
} from "./Attachments";
import { FileEditorView, type OpenFileState } from "./FileEditor";
import { FileTree } from "./FileTree";
import { fsReadFile, fsWriteFile, sondesDisque, type DirEntry } from "./fsClient";
import { McpSection } from "./McpSection";
import { VeilleurSection } from "./VeilleurSection";
import { useFavorisModeles } from "./useFavorisModeles";
import { agentsList, type AgentInfo, type AgentScope } from "./orchestrationClient";
import {
  type ProjectConfig,
} from "./projectAdmin";
import type { ProviderConfig } from "./providerAdmin";
import { compteAPersister, compteAuDepart, compteExplicite, defautDeProjet, lireChoixMoteur, resoudreCompteSession, useComptesClaude, type CompteClaude } from "./comptesClaude";
import { useCompteSession } from "./useCompteSession";
import { useCommandesSlash } from "./useCommandesSlash";
import {
  claudeAbort,
  claudeRelease,
  claudeSetModel,
  claudeTitreDiscussion,
  modelsDetail,
  neutralAbort,
  type ModelDetail,
  type PermissionMode,
  type RouteTarget,
  type RouteTier,
  type SlashCommandInfo,
} from "./sidecar";
import { sortByRecent } from "./sessionStore";
import { serviceFonds } from "./fondsInstance";
import { PanneauLateral, SidebarSection } from "./SidebarSection";
import { useComposerLiveDraft } from "./useComposerLiveDraft";
import { useComposerUndo } from "./useComposerUndo";
import { useRovingFocus } from "./useRovingFocus";
import { useStickToBottom } from "./useStickToBottom";
import { BoutonArret, ChatComposerEnvoi } from "./ChatComposerEnvoi";
import { asRecord } from "./base";
import { contextTokens, texteLuDuDernierTour, type AgentTurn } from "./agentTurns";

import { VoiceButtons, VoiceStatus } from "./VoiceControls";
import {
  DEFAULT_CONVERSATION_SETTINGS,
  useVoiceComposer,
  type ConversationSettings,
} from "./useVoiceComposer";
import { stateRead, stateWrite } from "./stateClient";
import { subscribeProvidersPushed } from "./providersBus";
import { publishContext, registerCompactHandler } from "./contextBus";
import type { ProjectsLoadState } from "./useProjects";
import { useConversationRuntime } from "./useConversationRuntime";
import { prochainOnglet } from "./onglets";
import { BarreOnglets } from "./BarreOnglets";
import { ongletApresFermeture } from "./fermetureOnglets";
import { useConnaissancesDetectees } from "./useConnaissancesDetectees";
import { sessionApresTourDeFond, sessionAvecRuntime } from "./fusionSessions";
import { insererCommandeSlash, matchSlashCommands, menuApresFrappe, menuFerme, type EtatMenuSlash } from "./menuSlash";
import { ongletEnChargement, ongletLu, ongletModifie, ongletsRenommes, ongletsSansChemin } from "./ongletsFichiers";
import { PermissionModal } from "./PermissionModal";
import { useDemandesEnAttente } from "./useDemandesEnAttente";
import { EnAttenteSection } from "./EnAttenteSection";
import {
  buildPersistedEntry,
  candidatTitre,
  convIdOfTab,
  convTabId,
  EMPTY_TAB,
  emptyProjectState,
  freshRuntime,
  freshSession,
  fusionnerMoteur,
  avecCompteMoteur,
  moteurNouvelleSession,
  isConvTab,
  resolveAgentSelection,
  SAVE_DEBOUNCE_MS,
  sanitizePersistedConversations,
  sessionStateFromPersisted,
  texteRecherchable,
  type AgentSelection,
  type ConvRuntime,
  type PersistedConversations,
  type ProjectSession,
  type ProjectState,
} from "./modeleProjet";
import { dedupDocsByPath, type PinnedDoc } from "./connaissances";
import { type DebordNotice } from "./debordNotice";
import { suivreInstant, type InstantSuivi } from "./heureDiscrete";
import { BadgesProjet, BandeauxOnglets, EcranSansProjet } from "./agentPageEcrans";
import { useBattementReveil } from "./useReveil";
import { gererReveils } from "./reveilRuntime";
import { ReveilBanniere, ReveilControl } from "./ReveilControl";
import { AgentTranscript } from "./agentTranscript";
import { LlmSection, SessionsSection } from "./agentSidebarDroit";
import { ConnaissancesSection } from "./agentSidebarConnaissances";
import { effortsPour, type EffortLevel } from "./modelesAbonnementClaude";
import { choixApresAnnulation, effortPourAnnulation, withChangementAnnule, type ChoixModele } from "./changementModele";
import { annulerCompactionDemandee, avecCompactEnFile, COMMANDE_COMPACT } from "./compactionDemandee";
import { lireModeleDefaut, MODELE_DEFAUT_USINE, resoudreModeleSession } from "./modeleDefaut";
import { creerEnvoiProjet } from "./envoiProjet";
import { useConfigAffichee } from "./useConfigAffichee";
import { conversationsAFermer, messageFermetureAgent } from "./fermetureDemandee";
import { useConnaissances } from "./useConnaissances";
import { useArchivesSessions } from "./useArchivesSessions";
import { AVIS_ECRITURE_REFUSEE, creerSerie, jugerEcritureProjet, signalerEchecEcritureProjet } from "./gardePersistanceProjet";
import { logUi } from "./journal";
import { dejaTentee, doitTitrer, marquerTentee, poserTitreIA } from "./titresDiscussions";
import { useRattrapageTitres } from "./useRattrapageTitres";
import { isUnderPath, projectStateFromPersisted, renamedPath } from "./hydratationProjet";
import { choisirProjetInitial, cleDernierProjet } from "./fenetreProjet";
import { etiquetteFenetreCourante, listerProjetsOuverts, poidsProjetsRecents, revendiquerProjet } from "./fenetreClient";
import { Deroulant } from "./Deroulant";
import { confirmer } from "./confirmer";

const MAX_OPEN_FILES = 6;

/* ---------- En-tête de page ---------- */

/*
 * T-080 — le mode Auto (routage descendant par tier) a été retiré des Projets ; `routedTier`/
 * `routedTarget` ci-dessous ne SONT PLUS ÉCRITS ici (structure partagée avec ChatPage.tsx, où
 * la stratégie montante reste active) — lus/restaurés pour compatibilité de forme uniquement.
 */

/* ---------- Page ---------- */

interface AgentPageProps {
  projects: ProjectConfig[];
  projectsLoadState: ProjectsLoadState;
  /** Fournisseurs neutres configurés (Ollama/OpenRouter/custom) — voir le sélecteur « Moteur ». */
  providers: ProviderConfig[];
  onGoToConfig: () => void;
  /** Micro choisi dans Configuration › Dictée (vide = défaut système). */
  micDeviceId?: string;
  /** Réglages « Mode conversation » de la config voix (défauts si absents). */
  conversationConfig?: ConversationSettings;
  /**
   * Cette page est-elle celle affichée ? Les six pages restent montées en
   * permanence (voir App.tsx) : la voix a besoin de savoir qu'on l'a quittée
   * pour refermer le micro (voir useVoiceComposer.ts).
   */
  pageVisible?: boolean;
}

export interface AgentPageHandle {
  /**
   * Sélection demandée depuis l'extérieur (palette Ctrl+Maj+P). Renvoie `false`
   * si refusée — un run est en cours, ou `id` ne correspond à aucun projet
   * connu — auquel cas l'appelant affiche un message discret et ne change
   * pas d'onglet.
   */
  requestSelectProject: (id: string) => boolean;
  /** Chemin du projet sélectionné (menu Terminal de l'en-tête) — null si aucun. */
  getSelectedProjectPath: () => string | null;
  /**
   * Raccourci global Ctrl+N (voir App.tsx) : nouvelle session du projet
   * courant. Renvoie `false` si refusée (run en cours) — l'appelant reste
   * alors silencieux, comme le bouton correspondant.
   */
  newSession: () => boolean;
  /**
   * Raccourci global Ctrl+K (voir App.tsx) : vide les tours de la session
   * ACTIVE sans en créer de nouvelle. Renvoie `false` si refusée (run en
   * cours) — la confirmation destructive est à la charge de l'appelant.
   */
  clearConversation: () => boolean;
  /**
   * Un tour est-il en cours ? Consultée par App.tsx AVANT d'afficher la
   * confirmation de Ctrl+K — un run en cours doit rester un no-op
   * totalement silencieux (aucune modale), pas juste un clic sans effet.
   */
  isStreaming: () => boolean;
  /** Place le curseur dans le composeur (arrivée sur la page, vidage, nouvelle conversation). */
  focusComposer: () => void;
}

export const AgentPage = forwardRef<AgentPageHandle, AgentPageProps>(function AgentPage(
  {
    projects,
    projectsLoadState,
    providers,
    onGoToConfig,
    micDeviceId = "",
    conversationConfig = DEFAULT_CONVERSATION_SETTINGS,
    pageVisible = true,
  }: Readonly<AgentPageProps>,
  ref,
) {
  const [selectedProjectId, setSelectedProjectIdState] = useState<string | null>(null);
  /*
   * Miroir SYNCHRONE (même patron que `sessionsRef`) : la fin d'un tour
   * d'ARRIÈRE-PLAN lit ce ref pour savoir si le projet affiché est encore
   * celui qui a lancé le tour. Sans lui, la sauvegarde de fin de tour
   * combinait le `selectedProjectId` capturé à l'envoi (ancien projet) avec
   * les sessions lues par refs (nouveau projet) — et écrivait les sessions du
   * nouveau projet sous la clé de l'ancien. Voir la garde de `handleSend`.
   */
  const selectedProjectIdRef = useRef<string | null>(null);
  /** T-186 — projet dont les sessions sont RÉELLEMENT dans `sessionsRef` (posé par `loadProjectStateIntoView`) ; garde de `persistProject`. */
  const projetChargeRef = useRef<string | null>(null);
  /** T-186 — une bascule de projet à la fois (voir `selectProject`). */
  const [serieBascules] = useState(creerSerie);
  function setSelectedProjectId(next: string | null) {
    selectedProjectIdRef.current = next;
    setSelectedProjectIdState(next);
  }
  // Sauvegarde de la dernière conversation vidée (Ctrl+K) + bandeau d'annulation.
  // `convId` identifie LA conversation vidée : « Annuler » restaure dans
  // celle-là précisément — jamais dans la conversation active du moment, qui a
  // pu changer entre-temps (bug historique : vider, créer une session neuve,
  // cliquer Annuler ⇒ les anciens tours réapparaissaient dans la neuve).
  const clearedBackupRef = useRef<{
    convId: string;
    turns: AgentTurn[];
    sessionId: string | null;
    /** R2 — affinité de session du mode Auto, restaurée avec les tours. */
    routedTier: RouteTier | null;
    routedTarget: RouteTarget | null;
  } | null>(null);
  const [clearedNotice, setClearedNotice] = useState(false);
  /** S3 — injecteurs des tours Claude en cours, par conversation : posés par
   *  `handleSend` au démarrage du tour, retirés à sa fin. Leur présence EST
   *  le signal qu'une demande peut être glissée dans le tour (claude.push). */
  const injectorsRef = useRef<Map<string, (text: string, attachments?: import("./Attachments").SentAttachment[]) => void>>(new Map());
  const pushesEnCoursRef = useRef<Map<string, import("./agentTurns").PushEnCoursDeTour<import("./Attachments").DraftAttachment>[]>>(new Map());
  const piecesARenvoyerRef = useRef<Map<string, import("./agentTurns").PushEnCoursDeTour<import("./Attachments").DraftAttachment>[]>>(new Map());
  // T-062 — étiquette de CETTE fenêtre, clé de mémoire qui en découle, registre porté par la
  // coquille : de quoi n'ouvrir un projet que dans UNE fenêtre (etude-deux-projets.md §7).
  // `lastProjectLoaded`/`fenetresOuvertes` gardent la sélection initiale tant qu'ils n'ont rien.
  const etiquetteFenetre = etiquetteFenetreCourante();
  const lastProjectKey = cleDernierProjet(etiquetteFenetre);
  const lastProjectIdRef = useRef<string | null>(null);
  const [lastProjectLoaded, setLastProjectLoaded] = useState(false);
  const [fenetresOuvertes, setFenetresOuvertes] = useState<{ ouverts: Record<string, string>; poids: Record<string, number> } | null>(null);

  useEffect(() => {
    stateRead<unknown>(lastProjectKey)
      .then((raw) => {
        const value = asRecord(raw).projectId;
        if (typeof value === "string" && value) lastProjectIdRef.current = value;
      }) // sans mémoire lisible : on ouvrira le premier projet déclaré
      .catch(() => {}).finally(() => setLastProjectLoaded(true));
    void Promise.all([listerProjetsOuverts(), poidsProjetsRecents()]).then(([ouverts, poids]) => setFenetresOuvertes({ ouverts, poids }));
  }, [lastProjectKey]);

  /** Mémorise le projet ouvert pour le prochain démarrage (best effort). */
  function rememberLastProject(id: string) {
    lastProjectIdRef.current = id;
    void stateWrite(lastProjectKey, { projectId: id }).catch(() => {});
  }
  // État des projets non affichés à l'écran (Map en mémoire, mise en miroir
  // sur disque — voir persistedConversationsRef ci-dessous). Un `ref` suffit
  // pour la Map elle-même : lue/écrite uniquement au moment de la bascule,
  // jamais rendue directement.
  const projectStatesRef = useRef<Map<string, ProjectState>>(new Map());

  // Document complet persisté (toutes conversations, toutes clés) : source
  // de vérité pour `state_write`, qui REMPLACE le fichier (pas de fusion
  // côté Rust) — on doit donc toujours réécrire le document entier.
  const persistedConversationsRef = useRef<PersistedConversations>({});
  // Chemins de fichiers restaurés du disque mais pas encore relus
  // (contenu vide) : `triggerLazyLoad` les consomme au moment de l'activation.
  const pendingLazyLoadsRef = useRef<Set<string>>(new Set());
  const stateInitRef = useRef(false);
  const hydrationDoneRef = useRef(false);
  const [statePhase, setStatePhase] = useState<"loading" | "loaded">("loading");

  // « Autonome » par défaut (choix utilisateur 2026-07-19) : l'agent exécute
  // commandes et éditions sans validation ; repasser à « Valider chaque
  // action » via le sélecteur pour retrouver les modales de permission.
  const [permissionMode, setPermissionMode] = useState<PermissionMode>("bypassPermissions");
  // Moteur : `null` = Claude, sinon l'id d'un fournisseur neutre (sélecteur « Moteur », état PAR SESSION persisté).
  // Compte Claude : `compteChoisi` = choix explicite de la session (`null` = défaut du projet, sinon perso).
  const [engineProviderId, setEngineProviderId] = useState<string | null>(null);
  const [compteChoisi, setCompteChoisi] = useState<CompteClaude | null>(null);
  const comptes = useComptesClaude();
  const defautProjet = defautDeProjet(projects.find((p) => p.id === selectedProjectId));
  const { compte: compteClaude, attente: compteAttente } = useCompteSession({ choisi: compteChoisi, defautProjet, projetId: selectedProjectId, comptes, visible: pageVisible });
  const [model, setModel] = useState("");
  // Effort de raisonnement : simple état de la page (comme le moteur et le mode
  // de permission), pas par session. "" = Défaut. Retombe sur Défaut dès que le
  // modèle courant ne supporte plus le niveau choisi.
  const [effort, setEffort] = useState<EffortLevel | "">("");
  useEffect(() => { setEffort((e) => (e !== "" && effortsPour(engineProviderId === null ? model : null).includes(e) ? e : "")); }, [model, engineProviderId]);
  /** T-080 — modèle par défaut des sessions, réglé dans Configuration (modeleDefaut.ts). */
  const [modeleDefaut, setModeleDefaut] = useState(MODELE_DEFAUT_USINE);
  useEffect(() => { void lireModeleDefaut().then((m) => { setModeleDefaut(m); setModel((p) => (p === "" ? m : p)); }); }, []);
  /** Modèle d'une session relue : `__auto__` (mode Auto supprimé) et le vide migrent vers le défaut. */
  const modelePourSession = (s: ProjectSession) => resoudreModeleSession(s.engine.model, s.routedTarget?.model, modeleDefaut);

  // Agent sélectionné (sélecteur « Agent », section LLM) : `null` = manuel.
  // Fait partie de l'état PAR SESSION (persisté comme `engine`, voir
  // `ProjectSession.selectedAgent`). Ne contient QUE la référence (nom +
  // portée) — la configuration réellement appliquée est relue à chaque rendu
  // depuis `projectAgents` (voir `selectedAgent` ci-dessous), jamais recopiée
  // ici, pour ne jamais désynchroniser affichage et fichier source.
  const [selectedAgentKey, setSelectedAgentKey] = useState<AgentSelection | null>(null);

  // Modèles du fournisseur neutre actif (pattern de ChatPage.tsx) — non
  // pertinent/vide tant que `engineProviderId` est `null` (Claude).
  const [neutralModels, setNeutralModels] = useState<ModelDetail[]>([]);
  const [neutralModelsState, setNeutralModelsState] = useState<"idle" | "loading" | "error">("idle");
  const [neutralModelsError, setNeutralModelsError] = useState("");
  // Favoris du fournisseur neutre actif : groupe « Favoris » en tête du
  // sélecteur. Sans effet côté Claude (abonnement), qui n'a pas de catalogue.
  const [neutralFeaturedIds, basculerFavoriNeutre] = useFavorisModeles(engineProviderId);

  // Sessions du projet COURANT — voir le commentaire détaillé plus bas
  // (juste avant `permissionQueue`) : ces deux déclarations doivent précéder
  // le bloc runtime ci-après, qui en a besoin (`activeSessionId`).
  const [sessions, setSessionsState] = useState<ProjectSession[]>([]);
  const [activeSessionId, setActiveSessionIdState] = useState<string>("");
  /*
   * Miroirs SYNCHRONES de `sessions`/`activeSessionId` (même patron que
   * `openConversationIdsRef`) : `buildLiveSessions` les lit au lieu de l'état
   * fermé dans la closure. Sans cela, un callback LONG (fin de tour, qui
   * s'exécute des minutes après son `handleSend`) reconstruisait la liste
   * depuis un `sessions` PÉRIMÉ et la réécrivait — toute conversation créée
   * pendant le tour (« + », onglet rouvert depuis l'historique) disparaissait
   * de la liste, donc son ONGLET aussi (la barre ignore un id sans session),
   * et la perte était même persistée. Constaté le 2026-07-31.
   */
  const sessionsRef = useRef<ProjectSession[]>(sessions);
  const activeSessionIdRef = useRef<string>(activeSessionId);
  function setSessions(next: ProjectSession[] | ((prev: ProjectSession[]) => ProjectSession[])) {
    const value = typeof next === "function" ? next(sessionsRef.current) : next;
    sessionsRef.current = value;
    setSessionsState(value);
  }
  function setActiveSessionId(next: string) {
    activeSessionIdRef.current = next;
    setActiveSessionIdState(next);
  }

  /*
   * ---------- Runtime vif PAR CONVERSATION (Lot Onglets multiples) ----------
   * `ConvRuntime` remplace les anciens `turns`/`sessionId`/`streaming`/`activeRequestId`/
   * `draft`/`queuedPrompts`/`mcpUsage` mono-valués : chaque conversation OUVERTE (voir
   * `openConversationIds` plus bas) a son propre runtime, qui continue d'évoluer même onglet
   * non affiché — c'est ce qui permet à un tour de streamer en arrière-plan.
   *
   * Stocké dans une Map en `ref` (pas `useState`) : les callbacks de streaming (`onText`,
   * `onToolUse`… dans `sendViaClaudeEngine`/`sendViaNeutralEngine`) CAPTURENT l'id de
   * conversation par fermeture (comme `assistantId`) et écrivent toujours dans la bonne via
   * `updateRuntime(convId, …)`, quel que soit l'onglet affiché à l'arrivée du chunk.
   * `runtimeTick` est le seul bout d'état React : il force un rendu à chaque mutation pour que
   * le point « ● » d'un onglet en arrière-plan et le contenu affiché restent à jour — la
   * DONNÉE vit dans le dépôt de runtimes, lu à chaque rendu (`getRuntime`), jamais en `useState`
   * (qui imposerait de recréer la Map entière à chaque delta de streaming).
   */
  const { depot: runtimes, tick: runtimeTick } = useConversationRuntime<ConvRuntime>(freshRuntime);

  /** Runtime vif d'une conversation — créé vierge à la volée si absent (première fois qu'on le lit). */
  function getRuntime(convId: string): ConvRuntime {
    return runtimes.lire(convId);
  }

  /**
   * Amorce le runtime d'une conversation depuis sa dernière copie connue
   * (`ProjectSession.turns`/`sessionId`) SI elle n'a encore jamais été
   * ouverte cette exécution — ne touche jamais un runtime déjà vivant (une
   * conversation en cours de streaming ne doit jamais être réinitialisée par
   * une réouverture de son onglet).
   */
  function ensureRuntime(
    session: Pick<ProjectSession, "id" | "turns" | "sessionId" | "routedTier" | "routedTarget" | "reveils" | "reveilsHistorique">,
  ) {
    runtimes.amorcer(session.id, () =>
      freshRuntime(
        session.turns,
        session.sessionId,
        session.routedTier,
        session.routedTarget,
        session.reveils,
        session.reveilsHistorique,
      ),
    );
  }

  /** Écrit dans le runtime d'UNE conversation précise et force un nouveau rendu (voir le commentaire ci-dessus). */
  function updateRuntime(convId: string, updater: (prev: ConvRuntime) => ConvRuntime) {
    runtimes.ecrire(convId, updater);
  }

  /** Variante ciblée sur les tours — remplace l'ancien `updateTurns` mono-conversation, désormais paramétré par `convId`. */
  function updateTurnsFor(convId: string, updater: (prev: AgentTurn[]) => AgentTurn[]) {
    updateRuntime(convId, (r) => ({ ...r, turns: updater(r.turns) }));
  }

  // `runtimeTick` n'est lu nulle part d'autre : cette ligne est la SEULE
  // dépendance de rendu sur ce compteur, ce qui suffit à ce que React
  // reprogramme un rendu à chaque mutation de n'importe quel runtime.
  void runtimeTick;

  // Copie VIVE de la conversation ACTIVE (celle affichée/éditée) — dérivée du
  // runtime à CHAQUE rendu, plus un `useState` séparé : `activeSessionId`
  // pilote déjà le rendu, `runtimeTick` couvre les mutations de streaming.
  const activeRuntime = activeSessionId ? getRuntime(activeSessionId) : freshRuntime();
  const turns = activeRuntime.turns;
  const sessionId = activeRuntime.sessionId;
  const streaming = activeRuntime.streaming;
  const draft = activeRuntime.draft;
  const queuedPrompts = activeRuntime.queuedPrompts;
  const mcpUsage = activeRuntime.mcpUsage;
  // R3 — bandeau de débord de la conversation ACTIVE (voir DebordNotice).
  const debordNotice = activeRuntime.debordNotice;
  // T-101 — `ConvRuntime` (modeleProjet.ts) est hors périmètre de ce chantier :
  // pas d'horodatage de source à y ranger. L'heure retenue est donc celle de
  // la RÉCEPTION par CETTE page (repli prévu par le ticket) — `suivreInstant`
  // ne l'avance que quand `debordNotice` change réellement, jamais au rendu.
  const debordNoticeAtRef = useRef<InstantSuivi<DebordNotice> | null>(null);
  debordNoticeAtRef.current = suivreInstant(debordNoticeAtRef.current, debordNotice, Date.now());
  const debordNoticeAt = debordNoticeAtRef.current?.instant ?? null;
  // T-120 — réveil de la conversation ACTIVE : armé/désarmé depuis ici, et sa
  // dernière trace (§6) — voir ReveilControl.tsx.
  const activeReveils = activeRuntime.reveils;
  const reveilNotice = activeRuntime.reveilNotice;
  // T-120 — enregistrement/suppression d'un réveil, avec ÉCRITURE SUR LE
  // DISQUE immédiate : un réveil qui ne survit pas à un rechargement n'est
  // pas une promesse (voir gererReveils, reveilRuntime.ts).
  const { enregistrer: enregistrerReveil, supprimer: supprimerReveil } = gererReveils(
    runtimes,
    activeSessionId && selectedProjectId ? activeSessionId : null,
    () => {
      if (!selectedProjectId) return;
      const liveSessions = buildLiveSessions();
      setSessions(liveSessions);
      persistProject(selectedProjectId, liveSessions, activeSessionIdRef.current);
    },
  );
  /**
   * S3 — une demande peut-elle être glissée dans le tour en cours ? Moteur
   * Claude uniquement : le moteur neutre n'a pas d'entrée streamée à alimenter,
   * et le Chat en mode pur n'appelle aucun outil (aucun point d'injection).
   */
  const canInject = activeRuntime.activeEngine === "claude" && activeRuntime.activeRequestId !== null;

  /** Brouillon : toujours celui de la conversation ACTIVE — seule celle-ci a un composeur affiché. */
  function setDraft(value: string) {
    if (activeSessionId) updateRuntime(activeSessionId, (r) => ({ ...r, draft: value }));
  }
  /** Brouillon VIF de la conversation active (le runtime, jamais la valeur de rendu — voir useComposerLiveDraft.ts). */
  function getLiveDraft(): string {
    return activeSessionId ? getRuntime(activeSessionId).draft : "";
  }
  /** File d'attente de la conversation ACTIVE : retire le message à l'index donné (pastille d'annulation). */
  function removeQueuedPrompt(index: number) {
    if (!activeSessionId) return;
    reposerPiecesOrphelines(activeSessionId, [getRuntime(activeSessionId).queuedPrompts[index] ?? ""], "Message retiré de la file");
    updateRuntime(activeSessionId, (r) => ({ ...r, queuedPrompts: r.queuedPrompts.filter((_, i) => i !== index) }));
  }

  // Menu « / » du composeur (slash-commands/skills du projet) : la référence
  // du textarea sert à lire/poser la position du curseur (détection du token
  // « /frag » et repositionnement après insertion) ; `pendingCursorRef` porte
  // une position de curseur à appliquer au prochain rendu (on ne peut pas
  // appeler `setSelectionRange` avant que React ait commité la nouvelle
  // valeur du textarea, voir l'effet juste après `applySlashCommand`).
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingCursorRef = useRef<number | null>(null);
  const [slashMenu, setSlashMenu] = useState<EtatMenuSlash>({
    open: false,
    fragment: "",
    start: 0,
    selected: 0,
  });
  // Frappe fluide : écriture silencieuse dans le runtime + re-rendu de
  // rattrapage débouncé, au lieu d'un re-rendu de page par caractère. Déclaré
  // AVANT l'effet de curseur ci-dessous : la valeur doit être poussée dans le
  // DOM avant qu'on y pose `setSelectionRange`.
  const { onComposerChange, brouillonVide } = useComposerLiveDraft({
    textareaRef,
    draft,
    writeDraft: (value) => {
      if (activeSessionId) runtimes.poser(activeSessionId, { ...getRuntime(activeSessionId), draft: value });
    },
  });
  // Ctrl+Z/Ctrl+Maj+Z dans le composeur : pile d'annulation maison, le natif
  // étant cassé par les écritures programmatiques du brouillon (voir useComposerUndo.ts).
  const { handleUndoKey } = useComposerUndo(activeSessionId, getLiveDraft, setDraft);
  // Applique une position de curseur en attente APRÈS que React a commité la
  // nouvelle valeur du textarea (voir `applySlashCommand`) — poser
  // `setSelectionRange` avant le commit viserait encore l'ancienne valeur.
  useEffect(() => {
    if (pendingCursorRef.current === null) return;
    const pos = pendingCursorRef.current;
    pendingCursorRef.current = null;
    const el = textareaRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(pos, pos);
    }
  }, [draft]);
  // Filet de sécurité pour les remises à zéro du brouillon hors saisie
  // clavier (envoi, nouvelle session…) : un texte vide ne commence jamais
  // par « / », le menu doit donc se refermer même sans passer par `onChange`.
  useEffect(() => {
    if (draft === "") setSlashMenu(menuFerme);
  }, [draft]);

  // Pièces jointes du composeur (voir Attachments.tsx) : le contrat sidecar
  // (docs/protocol.md) ne les prévoit QUE pour `claude.start`, pas
  // `neutral.start` — le composeur les désactive donc tant que le moteur
  // neutre est actif pour la session (voir `attachmentsSupported`), et les
  // purge à chaque bascule de moteur/session/projet pour ne jamais en garder
  // en attente pour le mauvais moteur. Purgées DÈS L'ENVOI (voir `handleSend`)
  // — elles sont déjà parties et figurent dans le tour affiché ; les laisser
  // dans le tiroir pendant tout le tour laissait croire qu'elles n'étaient pas
  // encore envoyées. Reposées telles quelles si le tour échoue (`restore`).
  const {
    attachments,
    addFiles,
    beginImage,
    resolveImage,
    removeAttachment,
    clear: clearAttachments,
    restore: restoreAttachments,
    error: attachmentsError,
    setError: setAttachmentsError,
  } = useAttachmentDraft();
  const [composerDragOver, setComposerDragOver] = useState(false);
  // T-080 — le moteur d'un tour est désormais connu d'avance (plus de
  // routage à l'envoi) : seul le moteur neutre interdit les pièces jointes.
  const attachmentsSupported = engineProviderId === null;
  // Au moins une image collée encore en cours d'encodage : l'envoi doit
  // attendre (sinon on enverrait une pièce jointe sans données).
  const attachmentsPending = attachments.some((a) => a.loading);

  // `sessions`/`activeSessionId` sont déclarés PLUS HAUT (le bloc runtime par
  // conversation en dépend). `sessions` porte la dernière copie connue des
  // champs lourds de chaque conversation ; les conversations OUVERTES en
  // onglet ont, elles, un runtime vif dans le dépôt de runtimes qui prime — voir
  // `buildLiveSessions`, qui recombine les deux à chaque sauvegarde.
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingSessionTitle, setEditingSessionTitle] = useState("");
  const sessionTitleSkipBlurRef = useRef(false);
  const [confirmDeleteSessionId, setConfirmDeleteSessionId] = useState<string | null>(null);

  // Outils auto-autorisés (« ne plus demander ») — durée de vie : la session
  // de l'application, tous projets confondus.
  const autoAllowToolsRef = useRef<Set<string>>(new Set());

  // Onglets éditeur : "conversation" ou le chemin d'un fichier ouvert.
  const [activeTab, setActiveTab] = useState<string>(EMPTY_TAB);
  const [openFiles, setOpenFiles] = useState<OpenFileState[]>([]);
  const [openFilesNotice, setOpenFilesNotice] = useState<string | null>(null);
  // T-181 — file des questions/permissions en attente : survit au changement
  // de projet et au vidage (le tour attend toujours côté sidecar).
  const demandes = useDemandesEnAttente({
    projetCourantId: selectedProjectId,
    projets: projects,
    sessionsCourantes: sessions,
    sessionsDe: (id) => projectStatesRef.current.get(id)?.sessions,
    conversationActiveId: activeSessionId,
    autoAllowToolsRef,
    selectProject: (id) => selectProject(id),
    selectSession: (id) => selectSession(id),
    avertir: setOpenFilesNotice,
  });
  /** Conversations ouvertes en onglet, dans l'ordre d'affichage de la barre. */
  const [openConversationIds, setOpenConversationIdsState] = useState<string[]>([]);
  const openConversationIdsRef = useRef(openConversationIds);
  /**
   * Écrit l'état ET la ref de façon SYNCHRONE : `persistProject` lit la ref
   * juste après l'appel (même tour de boucle), un miroir par `useEffect`
   * arriverait trop tard et persisterait la liste d'onglets d'AVANT la
   * fermeture/l'ouverture.
   */
  function setOpenConversationIds(next: string[] | ((prev: string[]) => string[])) {
    const value = typeof next === "function" ? next(openConversationIdsRef.current) : next;
    openConversationIdsRef.current = value;
    setOpenConversationIdsState(value);
  }

  // Badges de détection (.iaction/CLAUDE.md/.claude) — chemin complet si
  // présent à la racine du projet, `null` sinon. Alimentés par le
  // `fs_list_dir` racine déjà fait par FileTree (voir `handleRootEntries`),
  // pas de second appel dédié.
  const [projectBadges, setProjectBadges] = useState<{
    iactionPath: string | null;
    claudeMdPath: string | null;
    claudeDirPath: string | null;
  }>({ iactionPath: null, claudeMdPath: null, claudeDirPath: null });

  // Registre d'applications externes (Lot 5, voir appsAdmin.ts — `useApps`
  // porte le commentaire complet, T-108) : alimente le menu contextuel de
  // FileTree comme celui des références de fichiers du fil (menuReference.tsx).
  const apps = useApps();

  // MCP : la section (McpSection.tsx) interroge `mcp.status` et tient son badge
  // — la page ne garde qu'un jeton de rafraîchissement, bumpé au chunk `init`
  // de chaque tour (l'état constaté vient d'être réécrit).
  const [mcpReloadToken, setMcpReloadToken] = useState(0);

  // Les compteurs d'appels par serveur MCP sont PAR CONVERSATION (portés par
  // `ConvRuntime.mcpUsage`, incrémentés dans le `onToolUse` de `handleSend`) :
  // deux conversations ouvertes comptent leurs appels séparément, et le
  // panneau « MCP » affiche ceux de la conversation active (`mcpUsage`).

  // Modèles du moteur neutre (même pattern que `loadModels` dans
  // ChatPage.tsx) : rechargés à chaque changement de fournisseur — y compris
  // lors d'une restauration de projet, `engineProviderId` changeant alors
  // aussi. Si le modèle courant (restauré ou choisi) n'existe pas dans la
  // liste reçue, on retombe sur le premier modèle disponible.
  /** Numéro du dernier chargement lancé — voir la garde dans `loadNeutralModels`. */
  const dernierChargementModeles = useRef(0);

  const loadNeutralModels = useCallback(async (providerId: string) => {
    setNeutralModelsState("loading");
    setNeutralModelsError("");
    // Même garde d'obsolescence que dans ChatPage : deux chargements en vol se
    // résolvent dans l'ordre de leurs réseaux, pas dans celui des clics. Sans
    // elle, une réponse lente écrase une liste plus récente et désynchronise
    // le modèle sélectionné de son fournisseur.
    const demande = ++dernierChargementModeles.current;
    const estPerimee = () => demande !== dernierChargementModeles.current;
    try {
      // T-032 — `models.detail` : même requête que `models.list`, lue en entier
      // (nom, tarifs, contexte) pour que le sélecteur montre autre chose qu'un slug.
      const list = await modelsDetail(providerId);
      if (estPerimee()) return;
      setNeutralModels(list);
      setNeutralModelsState("idle");
      setModel((prev) => (list.some((m) => m.id === prev) ? prev : (list[0]?.id ?? "")));
    } catch (err) {
      if (estPerimee()) return;
      setNeutralModels([]);
      setNeutralModelsState("error");
      setNeutralModelsError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (engineProviderId !== null) void loadNeutralModels(engineProviderId);
    // Relance quand la table des fournisseurs atteint (enfin) le sidecar : au
    // démarrage, ce premier chargement part souvent avant providers.set et
    // échoue en « fournisseur inconnu ».
    const off = subscribeProvidersPushed(() => {
      if (engineProviderId !== null) void loadNeutralModels(engineProviderId);
    });
    return off;
  }, [engineProviderId, loadNeutralModels]);


  // Le mode « plan » n'existe pas côté moteur neutre (voir docs/protocol.md,
  // Lot 6) : bascule de sécurité si un projet neutre est restauré/sélectionné
  // avec ce mode encore actif (ex. venant d'une session Claude précédente).
  useEffect(() => {
    if (engineProviderId !== null && permissionMode === "plan") {
      setPermissionMode("default");
    }
  }, [engineProviderId, permissionMode]);

  // Recollage en bas du fil : voir useStickToBottom.ts (logique partagée avec
  // ChatPage — l'intention de l'utilisateur prime sur la position).
  const { scrollRef, scrollProps, collerEnBas, descendreEnBas } = useStickToBottom(turns, activeSessionId);

  // Miroirs toujours à jour de l'état affiché, pour la sauvegarde immédiate
  // en fin de tour (`handleSend`) : à ce moment-là, l'état React capturé à
  // l'appel de `handleSend` est périmé (plusieurs `setTurns`/`setSessionId`
  // ont eu lieu pendant le stream), il faut donc lire la valeur courante.
  const turnsRef = useRef(turns);
  const sessionIdRef = useRef(sessionId);
  const openFilesRef = useRef(openFiles);
  const activeTabRef = useRef(activeTab);
  useEffect(() => {
    turnsRef.current = turns;
  }, [turns]);
  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);
  useEffect(() => {
    openFilesRef.current = openFiles;
  }, [openFiles]);
  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  const selectedProject = projects.find((p) => p.id === selectedProjectId) ?? null;
  const cwd = selectedProject?.path ?? "";

  // Connaissances du projet : document épinglé, mode injection/RAG, index
  // d'embeddings — voir useConnaissances.ts (étape 8, 3/3).
  const {
    pinnedKnowledge,
    pinKnowledge,
    unpinKnowledge,
    knowledgeMode,
    changeKnowledgeMode,
    knowledgeIdx,
    indexingKnowledge,
    knowledgeIndexProgress,
    knowledgeIndexError,
    handleIndexKnowledge,
    reecrirePins,
  } = useConnaissances(selectedProjectId, cwd);

  // Connaissances AUTOMATIQUES (`.iaction/connaissances/`) et mémoire Claude
  // Code détectée (`.claude/memory/`) — voir useConnaissancesDetectees.ts.
  const { autoKnowledgeFiles, relireAutoKnowledge, claudeMemoryFiles } = useConnaissancesDetectees(cwd);

  // Commandes/skills du projet ET du compte du tour (menu « / ») — voir useCommandesSlash.ts.
  const slashCommands = useCommandesSlash(cwd, compteClaude, () => setSlashMenu(menuFerme));

  /*
   * Titres des discussions (T-197, docs/spec-titres-discussions.md).
   *
   * Le titre affiché est `titreSession` : renommage à la main, sinon `titreIA`
   * (généré par `claude.titreDiscussion` à la fin du premier échange), sinon le
   * repli tiré du premier message. Le CLI ne fournit plus de titre
   * (`claude.sessionTitles` est retiré : il titrait sur le bloc de connaissances
   * injecté).
   *
   * `titrerSession` est appelée à la fin d'un tour Claude réussi. La réponse
   * peut arriver quand l'utilisateur a changé d'onglet ou de projet :
   * `poserTitreIAProjet` retrouve la session par son id, dans le projet
   * d'ORIGINE, et ne touche pas à un renommage fait entre-temps. Silencieux à
   * l'écran quoi qu'il arrive : un échec garde le repli.
   */
  function sessionsDuProjet(projectId: string): ProjectSession[] | undefined {
    return selectedProjectIdRef.current === projectId ? sessionsRef.current : projectStatesRef.current.get(projectId)?.sessions;
  }

  /** La session avec ses tours VIFS (le runtime est plus frais que la copie de la liste pendant une conversation ouverte). */
  function sessionAvecToursVifs(s: ProjectSession): ProjectSession {
    const runtime = runtimes.consulter(s.id);
    return runtime ? { ...s, turns: runtime.turns } : s;
  }

  function poserTitreIAProjet(projectId: string, convId: string, titre: string) {
    if (selectedProjectIdRef.current === projectId) {
      const avant = sessionsRef.current;
      const apres = poserTitreIA(avant, convId, titre);
      if (apres === avant) return;
      setSessions(apres);
      persistProject(projectId, sessionsRef.current, activeSessionIdRef.current);
      return;
    }
    // Projet quitté : on écrit dans son état mémorisé et dans son fichier, comme `persistBackgroundConversation`.
    const stocke = projectStatesRef.current.get(projectId);
    if (!stocke) return;
    const apres = poserTitreIA(stocke.sessions, convId, titre);
    if (apres === stocke.sessions) return;
    const nextState: ProjectState = { ...stocke, sessions: apres };
    projectStatesRef.current.set(projectId, nextState);
    ecrireEntreeProjet(projectId, nextState);
  }

  /**
   * Écrit l'état d'UN projet dans le document persisté et son fichier (T-061 :
   * jamais le poste entier). Même garde d'hydratation partout : avant le
   * chargement disque, `persistedConversationsRef` ne reflète pas le disque et
   * écrire écraserait une conversation existante avec un état partiel.
   */
  function ecrireEntreeProjet(projectId: string, state: ProjectState) {
    if (!hydrationDoneRef.current) return;
    const next: PersistedConversations = { ...persistedConversationsRef.current, [projectId]: buildPersistedEntry(state) };
    persistedConversationsRef.current = next;
    void sauverProjet(IO_ETAT, projectId, next[projectId]).catch(echecEcritureProjet(projectId));
  }

  /** T-186 — un rejet de `sauverProjet` est journalisé et signalé, jamais avalé. */
  function echecEcritureProjet(projetId: string) {
    return (err: unknown) =>
      signalerEchecEcritureProjet(err, projetId, {
        journaliser: (message, fields) => logUi("error", "ui", message, { fields }),
        avertir: setOpenFilesNotice,
      });
  }

  async function titrerSession(projectId: string, convId: string, compte: CompteClaude) {
    const brute = sessionsDuProjet(projectId)?.find((s) => s.id === convId);
    if (!brute) return;
    const session = sessionAvecToursVifs(brute);
    const candidat = candidatTitre(session);
    if (!doitTitrer(candidat) || !candidat.echange) return;
    marquerTentee(convId);
    const titre = await claudeTitreDiscussion(candidat.echange.message, candidat.echange.reponse, compte);
    if (titre) poserTitreIAProjet(projectId, convId, titre);
  }

  // Connaissances AUTOMATIQUES sous la forme `PinnedDoc` (même forme que les
  // épinglées, pour réutiliser `buildKnowledgeBlock` tel quel), et la liste
  // réellement injectée au 1er tour = épinglées + auto, dédoublonnée par
  // chemin (un fichier à la fois épinglé et présent dans le dossier auto
  // n'est injecté qu'une fois — voir `dedupDocsByPath`). C'est aussi le
  // compte affiché par le badge de la section « Connaissances ».
  const autoKnowledgeDocs: PinnedDoc[] = autoKnowledgeFiles.map((e) => ({ path: e.path, name: e.name }));
  const injectedKnowledge = dedupDocsByPath([pinnedKnowledge, autoKnowledgeDocs]);

  // Agents déclarés visibles pour le projet courant (portées projet + global
  // + import Claude Code, `invalid` exclus — voir orchestrationClient.ts) :
  // rechargés à chaque changement de `cwd`, plus sur `subscribeProvidersPushed`
  // (même motif que `loadNeutralModels` ci-dessus — le premier appel peut
  // partir avant que le sidecar soit prêt). Auto-correction : si l'agent
  // actuellement sélectionné pour la session en vue n'est plus dans la liste
  // fraîchement reçue (supprimé, ou juste résolu pour la première fois après
  // une restauration), la sélection retombe silencieusement sur « manuel ».
  const [projectAgents, setProjectAgents] = useState<AgentInfo[]>([]);
  const loadProjectAgents = useCallback(async (path: string) => {
    try {
      const list = (await agentsList(path)).filter((a) => !a.invalid);
      setProjectAgents(list);
      setSelectedAgentKey((prev) =>
        prev && !list.some((a) => a.name === prev.name && a.scope === prev.scope) ? null : prev,
      );
    } catch {
      setProjectAgents([]);
    }
  }, []);

  useEffect(() => {
    setProjectAgents([]);
    if (!cwd) return;
    void loadProjectAgents(cwd);
    const off = subscribeProvidersPushed(() => void loadProjectAgents(cwd));
    return off;
  }, [cwd, loadProjectAgents]);

  // Agent réellement APPLIQUÉ (résolution de `selectedAgentKey` contre la
  // liste vivante) : `null` tant que non résolu (liste pas encore chargée,
  // ou agent introuvable — `loadProjectAgents` nettoie alors la sélection
  // sous peu). Les champs Moteur/Modèle/Permission ne se verrouillent que
  // sur cette valeur résolue, jamais sur la seule référence persistée.
  const selectedAgent: AgentInfo | null = selectedAgentKey
    ? (projectAgents.find((a) => a.name === selectedAgentKey.name && a.scope === selectedAgentKey.scope) ?? null)
    : null;

  // Regroupement par portée pour les `optgroup` du sélecteur (Projet / Global / Claude Code).
  const projectAgentsByScope = {
    project: projectAgents.filter((a) => a.scope === "project"),
    global: projectAgents.filter((a) => a.scope === "global"),
    claudeCode: projectAgents.filter((a) => a.scope === "claude-code"),
  };

  // T-151 — sessions hors plafond : archivées, jamais abandonnées (archivesSessions.ts).
  const archivage = useArchivesSessions(
    selectedProjectId,
    statePhase === "loaded",
    (p) => new Set([...sessionsRef.current, ...(persistedConversationsRef.current[p]?.sessions ?? [])].map((s) => s.id)),
    retirerDeLaVue,
  );

  /** Archive acquise : sort de la vue (sauf active/ouverte entre-temps) et du fichier projet, qu'on réécrit. */
  function retirerDeLaVue(projetId: string, ids: string[]): string[] {
    const sortantes = ids.filter((i) => i !== activeSessionIdRef.current && !openConversationIdsRef.current.includes(i));
    if (selectedProjectIdRef.current !== projetId || sortantes.length === 0) return [];
    setSessions((prev) => prev.filter((s) => !sortantes.includes(s.id)));
    persistProject(projetId, sessionsRef.current, activeSessionIdRef.current);
    return sortantes;
  }

  /*
   * T-197 — « Nommer les anciennes discussions (N) ». N = sessions vives du
   * projet affiché + archives éligibles selon la règle de déclenchement (une
   * archive jamais lue est comptée éligible : le compteur peut surestimer, pas
   * sous-estimer, jusqu'au passage). Rien ne part sans le clic.
   */
  const rattrapageTitres = useRattrapageTitres();
  const compteRattrapage = resoudreCompteSession(null, defautProjet, comptes).compte;
  const vivesATitrer = sessions.filter((s) => doitTitrer(candidatTitre(sessionAvecToursVifs(s))));
  const archivesATitrer = archivage.archives.filter((e) => e.aTitrer !== false && !e.titleCustom && !e.titreIA && !dejaTentee(e.id));
  const nATitrer = vivesATitrer.length + archivesATitrer.length;

  function lancerRattrapageTitres() {
    const projectId = selectedProjectIdRef.current;
    if (!projectId) return;
    const idsArchives = new Set(archivesATitrer.map((e) => e.id));
    void rattrapageTitres.lancer({
      ids: [...vivesATitrer.map((s) => s.id), ...archivesATitrer.map((e) => e.id)],
      nommer: async (id) => {
        // Projet quitté en cours de passage : le reste est ignoré, jamais écrit dans un autre projet.
        if (selectedProjectIdRef.current !== projectId) return undefined;
        if (idsArchives.has(id)) return archivage.nommerUneArchive(id, compteRattrapage);
        const brute = sessionsDuProjet(projectId)?.find((x) => x.id === id);
        if (!brute) return undefined;
        const session = sessionAvecToursVifs(brute);
        const candidat = candidatTitre(session);
        if (!doitTitrer(candidat) || !candidat.echange) return undefined;
        marquerTentee(id);
        return claudeTitreDiscussion(candidat.echange.message, candidat.echange.reponse, compteExplicite(session.engine) ?? compteRattrapage);
      },
      appliquer: (id, titre) => {
        if (!idsArchives.has(id)) poserTitreIAProjet(projectId, id, titre);
      },
    });
  }

  /** Clic sur une archive : relue, réinsérée dans les sessions vives, ouverte comme une session normale. */
  async function restoreArchive(id: string) {
    const projetId = selectedProjectIdRef.current;
    const ok = await archivage.restaurerArchive(id, (persistee) => {
      if (selectedProjectIdRef.current !== projetId) return false;
      setSessions([...buildLiveSessions(), sessionStateFromPersisted(persistee)]);
      return true;
    });
    if (ok) selectSession(id);
    else if (selectedProjectIdRef.current === projetId) setOpenFilesNotice("Archive illisible : voir le journal.");
  }

  /** Écrit l'entrée `id` dans le document persisté complet (best effort, no-op tant que non hydraté). */
  function persistProject(id: string, liveSessions: ProjectSession[], activeId?: string) {
    // Tant que l'hydratation initiale n'a pas eu lieu, `persistedConversationsRef`
    // ne reflète pas encore le disque : écrire maintenant écraserait une
    // conversation existante avec un état vide/partiel. On saute simplement
    // cette sauvegarde (rien n'est perdu en mémoire, seulement retardé).
    if (!hydrationDoneRef.current) return;
    // T-186 — les refs lues plus bas décrivent le projet CHARGÉ : écrire sous
    // la clé d'un autre y logerait les sessions du premier. Refus VISIBLE.
    const verdict = jugerEcritureProjet(id, projetChargeRef.current);
    if (!verdict.autorise) {
      logUi("error", "ui", `écriture du projet refusée : ${verdict.raison}`, { fields: verdict.champs });
      setOpenFilesNotice(AVIS_ECRITURE_REFUSEE);
      return;
    }
    const next: PersistedConversations = {
      ...persistedConversationsRef.current,
      [id]: buildPersistedEntry({
        sessions: liveSessions,
        // Défaut par REF (voir sessionsRef) : un appel tardif (fin de tour)
        // ne doit pas re-désigner comme active la conversation d'alors.
        activeId: activeId ?? activeSessionIdRef.current,
        openConversationIds: openConversationIdsRef.current,
        openFiles: openFilesRef.current,
        activeTab: activeTabRef.current,
      }),
    };
    persistedConversationsRef.current = next;
    // T-061 — seul le fichier de CE projet est écrit, plus jamais le poste entier.
    // Une écriture ratée ne bloque pas l'UI (la prochaine sauvegarde retentera) mais se voit.
    void sauverProjet(IO_ETAT, id, next[id]).catch(echecEcritureProjet(id));
    void archivage.archiverHorsPlafond(id, next[id]);
  }

  /**
   * Fin d'un tour dont le PROJET n'est plus affiché (l'utilisateur a basculé
   * pendant un streaming d'arrière-plan) : reporte le runtime de la
   * conversation dans l'état mémorisé du projet d'ORIGINE (Map en mémoire +
   * document persisté), sans rien reconstruire depuis les refs — elles
   * décrivent le projet AFFICHÉ, et les combiner avec la clé de l'ancien
   * écrivait les sessions d'un projet sous la clé d'un autre.
   */
  function persistBackgroundConversation(projectId: string, convId: string) {
    const stored = projectStatesRef.current.get(projectId);
    const runtime = runtimes.consulter(convId);
    if (!stored || !runtime) return;
    const maintenant = new Date().toISOString();
    const sessions = stored.sessions.map((s) => (s.id === convId ? sessionApresTourDeFond(s, runtime, maintenant) : s));
    const nextState: ProjectState = { ...stored, sessions };
    projectStatesRef.current.set(projectId, nextState);
    ecrireEntreeProjet(projectId, nextState);
  }

  const configAffichee = useConfigAffichee(activeSessionId, { providerId: engineProviderId, model, agent: selectedAgentKey });
  /**
   * Recombine les sessions du projet courant avec les runtimes VIFS de toutes
   * les conversations ouvertes en onglet — plus seulement de l'active : avec
   * les onglets multiples, plusieurs conversations peuvent avoir avancé
   * (streaming d'arrière-plan) depuis la dernière sauvegarde, et les oublier
   * ici perdrait leurs tours. Les conversations sans runtime (jamais ouvertes
   * cette exécution) sont laissées telles quelles. Le titre auto (non
   * personnalisé) est recalculé au passage.
   */
  function buildLiveSessions(): ProjectSession[] {
    // Lecture par REF (voir sessionsRef) : appelée depuis des callbacks
    // asynchrones longs, cette fonction doit repartir de la liste À JOUR, pas
    // de celle capturée au montage de la closure.
    return sessionsRef.current.map((s) => {
      const runtime = runtimes.consulter(s.id);
      if (!runtime) return s;
      // La config LLM (moteur/modèle/agent) n'est éditable que pour la
      // conversation active : ne l'écrase que pour celle-là, avec les réglages
      // du même rendu, jamais ceux de cette fermeture (T-223).
      const affichee = configAffichee(s.id);
      const configActive = affichee && { engine: fusionnerMoteur(s.engine, affichee.providerId, affichee.model), selectedAgent: affichee.agent };
      return sessionAvecRuntime(s, runtime, configActive, new Date().toISOString());
    });
  }

  // Chargement du document persisté, une seule fois (StrictMode-safe : même
  // pattern que useProjects/useProviders — le `ref` évite un double appel au
  // double montage/démontage de dev, l'état du composant survit à ce cycle).
  useEffect(() => {
    if (stateInitRef.current) return;
    stateInitRef.current = true;
    // T-061 — état éclaté : un fichier par projet, monolithe migré puis mis de côté.
    chargerProjets(IO_ETAT)
      .then((raw) => {
        persistedConversationsRef.current = sanitizePersistedConversations(raw);
      })
      .catch(() => {
        persistedConversationsRef.current = {};
      })
      .finally(() => setStatePhase("loaded"));
  }, []);

  // Hydratation : une fois le document persisté ET le registre de projets
  // chargés, on nettoie les entrées orphelines (projet supprimé du
  // registre) et on peuple la Map en mémoire pour chaque projet. Ne tourne
  // qu'une fois (`hydrationDoneRef`).
  useEffect(() => {
    if (hydrationDoneRef.current) return;
    if (statePhase !== "loaded" || projectsLoadState !== "ready") return;
    hydrationDoneRef.current = true;

    const raw = persistedConversationsRef.current;
    const validIds = new Set(projects.map((p) => p.id));
    const cleaned: PersistedConversations = {};
    for (const [id, entry] of Object.entries(raw)) {
      if (validIds.has(id)) cleaned[id] = entry;
      // T-061 — un projet disparu du registre est MIS DE CÔTÉ (`retire-…`),
      // plus jamais effacé d'un document réécrit : l'historique survit.
      else void retirerProjet(IO_ETAT, id);
    }
    persistedConversationsRef.current = cleaned;

    for (const [id, entry] of Object.entries(cleaned)) {
      // Ne pas écraser un état déjà présent en mémoire (session en cours
      // dans cet onglet avant même la fin de ce chargement disque).
      if (projectStatesRef.current.has(id)) continue;
      projectStatesRef.current.set(id, projectStateFromPersisted(entry, pendingLazyLoadsRef.current));
    }

    // Course possible avec l'auto-sélection ci-dessous : si un projet a déjà
    // été choisi (état vierge, faute de mieux) avant que ce chargement
    // disque arrive, on hydrate l'affichage a posteriori — seulement si rien
    // n'a encore été fait dessus, pour ne jamais écraser une conversation
    // démarrée entre-temps par l'utilisateur.
    if (selectedProjectId && cleaned[selectedProjectId] && turns.length === 0 && sessionId === null) {
      const restored = projectStatesRef.current.get(selectedProjectId);
      if (restored?.sessions.some((s) => s.id === restored.activeId)) {
        loadProjectStateIntoView(restored, selectedProjectId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statePhase, projectsLoadState, projects, selectedProjectId]);

  // Sauvegarde débouncée (~1,5 s) après tout changement pertinent du projet
  // affiché. Dépend des chemins des onglets ouverts (pas de leur contenu :
  // seuls les chemins sont persistés) via une clé stable plutôt que le
  // tableau `openFiles` complet, pour ne pas redémarrer le minuteur à chaque
  // frappe dans l'éditeur de fichier.
  const openFilePathsKey = openFiles.map((f) => f.path).join("\u0000");
  useEffect(() => {
    if (!selectedProjectId || !activeSessionId) return;
    serviceFonds().declarerConversation("projects", activeSessionId); // T-237 : le fond suit la conversation affichée
    const timer = window.setTimeout(() => {
      const liveSessions = buildLiveSessions();
      // Répercuté dans l'état affiché (pas seulement sur disque) : le
      // panneau « Sessions » reflète ainsi le titre auto/la date « mis à
      // jour » sans attendre une bascule. `sessions` n'est pas dans les
      // dépendances de cet effet (sinon boucle) — désactivé ci-dessous,
      // même pattern que le reste de ce fichier pour ce type d'effet.
      setSessions(liveSessions);
      persistProject(selectedProjectId, liveSessions, activeSessionId);
    }, SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedProjectId,
    activeSessionId,
    turns,
    sessionId,
    openFilePathsKey,
    activeTab,
    engineProviderId,
    compteChoisi,
    model,
    selectedAgentKey,
  ]);

  /** Charge un `ProjectState` restauré (ou vierge) dans l'affichage — onglets ouverts, session active, liste complète. */
  function loadProjectStateIntoView(next: ProjectState, projetId: string) {
    projetChargeRef.current = projetId;
    const activeSession = next.sessions.find((s) => s.id === next.activeId) ?? next.sessions[0];
    // Runtimes repartis de zéro : on change de PROJET, les conversations de
    // l'ancien tombent (leurs tours viennent d'être sauvegardés par
    // l'appelant) — SAUF celles encore en cours de STREAMING : couper leur
    // runtime perdrait le flux en route (les callbacks écrivent par convId
    // dans cette Map), et c'est leur survie ici qui permet à la fin du tour
    // de sauvegarder son résultat dans le projet d'ORIGINE (voir la garde de
    // fin de tour dans handleSend). Au retour dans ce projet, une
    // conversation dont le runtime a survécu n'est PAS ré-amorcée depuis sa
    // copie persistée (qui serait partielle).
    const kept = new Map<string, ConvRuntime>();
    for (const [convId, runtime] of runtimes.entrees()) {
      if (runtime.streaming) kept.set(convId, runtime);
    }
    runtimes.reinitialiser(kept);
    for (const conv of next.sessions) {
      if (next.openConversationIds.includes(conv.id) && !runtimes.connait(conv.id)) {
        runtimes.poser(conv.id, freshRuntime(conv.turns, conv.sessionId, conv.routedTier, conv.routedTarget, conv.reveils, conv.reveilsHistorique));
      }
    }
    setSessions(next.sessions);
    setActiveSessionId(activeSession.id);
    setOpenConversationIds(next.openConversationIds);
    setOpenFiles(next.openFiles);
    setActiveTab(next.activeTab);
    setEngineProviderId(activeSession.engine.providerId); setCompteChoisi(compteExplicite(activeSession.engine));
    setModel(modelePourSession(activeSession));
    // Résolution différée (voir le commentaire de `loadProjectAgents`) : au
    // moment d'une bascule de PROJET, `projectAgents` correspond encore à
    // l'ancien projet — c'est l'effet déclenché par le changement de `cwd`
    // qui validera cette sélection une fois la nouvelle liste chargée.
    setSelectedAgentKey(activeSession.selectedAgent);
  }

  // Aucun projet sélectionné mais la liste n'est plus vide (chargement initial, ou projet supprimé
  // ci-dessous) : `choisirProjetInitial` (T-062) rouvre le dernier projet utilisé, sauf s'il est déjà
  // ouvert AILLEURS (repli sur le libre le plus utilisé ; une fenêtre secondaire ignore le souvenir).
  // On attend `lastProjectLoaded` ET `fenetresOuvertes` (registre + stats) : pas de bascule visible.
  useEffect(() => {
    if (selectedProjectId !== null || projects.length === 0 || !lastProjectLoaded || fenetresOuvertes === null) return;
    const remembered = lastProjectIdRef.current;
    const id = choisirProjetInitial(remembered, projects.map((p) => p.id), fenetresOuvertes.ouverts, etiquetteFenetre, fenetresOuvertes.poids);
    if (id === null) return; // tous les projets déclarés sont déjà ouverts ailleurs (cas rare)
    setSelectedProjectId(id);
    if (id !== remembered) rememberLastProject(id); // supprimé, ou repli sur le libre le plus utilisé
    loadProjectStateIntoView(projectStatesRef.current.get(id) ?? emptyProjectState(), id);
    // Revendication : le registre lu plus haut n'est qu'un instantané.
    void revendiquerProjet(etiquetteFenetre, id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, selectedProjectId, lastProjectLoaded, fenetresOuvertes]);

  // Le projet sélectionné a été supprimé depuis Configuration : on efface
  // son état mémorisé (mémoire + disque) et on repart d'aucune sélection
  // (l'effet ci-dessus choisira un autre projet, s'il en reste).
  useEffect(() => {
    if (selectedProjectId !== null && !projects.some((p) => p.id === selectedProjectId)) {
      projectStatesRef.current.delete(selectedProjectId);
      if (selectedProjectId in persistedConversationsRef.current) {
        const next = { ...persistedConversationsRef.current };
        delete next[selectedProjectId];
        persistedConversationsRef.current = next;
        // T-061 — mis de côté (`retire-…`), plus jamais effacé d'un document.
        void retirerProjet(IO_ETAT, selectedProjectId);
      }
      setSelectedProjectId(null);
      projetChargeRef.current = null;
      runtimes.reinitialiser();
      setSessions([]);
      setActiveSessionId("");
      setOpenConversationIds([]);
      setOpenFiles([]);
      setActiveTab(EMPTY_TAB);
      demandes.retirerDuProjet(selectedProjectId);
      setEngineProviderId(null); setCompteChoisi(null);
      setModel(modeleDefaut);
      setSelectedAgentKey(null);
    }
  }, [projects, selectedProjectId]);

  /** T-062 — revendique AVANT de basculer : une seule fenêtre par projet (coquille indisponible : voir fenetreClient.ts). */
  function selectProject(id: string): Promise<boolean> {
    if (streaming) return Promise.resolve(false);
    return serieBascules.executer(() => basculerVersProjet(id));
  }

  /**
   * T-186 — corps de `selectProject`, exécuté EN SÉRIE : deux bascules ne se
   * chevauchent plus autour de l'`await`. Tout est relu par REF au moment où la
   * tâche s'exécute (la closure du rendu d'appel serait périmée pour une
   * bascule restée en file), et la garde « déjà sur ce projet » est rejouée.
   */
  async function basculerVersProjet(id: string): Promise<boolean> {
    if (id === selectedProjectIdRef.current) return true;
    const porteur = await revendiquerProjet(etiquetteFenetre, id);
    if (porteur) {
      setOpenFilesNotice("Ce projet est déjà ouvert dans une autre fenêtre, elle vient de passer devant.");
      return false;
    }
    const projetQuitte = selectedProjectIdRef.current;
    if (projetQuitte) {
      const liveSessions = buildLiveSessions();
      projectStatesRef.current.set(projetQuitte, {
        sessions: liveSessions,
        activeId: activeSessionIdRef.current,
        openConversationIds: openConversationIdsRef.current,
        openFiles: openFilesRef.current,
        activeTab: activeTabRef.current,
      });
      persistProject(projetQuitte, liveSessions, activeSessionIdRef.current);
    }
    setSelectedProjectId(id);
    rememberLastProject(id);
    loadProjectStateIntoView(projectStatesRef.current.get(id) ?? emptyProjectState(), id);
    clearAttachments();
    setOpenFilesNotice(null);
    setConfirmDeleteSessionId(null);
    setEditingSessionId(null);
    // Changement de projet : bandeau et filet d'annulation du vidage sans objet
    // (ils concernaient une conversation de l'ancien projet).
    setClearedNotice(false);
    clearedBackupRef.current = null;
    return true;
  }

  /** R2/R7 — efface plancher + cible de session de la conversation active (vestige du mode Auto retiré par T-080, voir l'en-tête de fichier). */
  function clearRoutedAffinity() {
    if (!activeSessionId) return;
    updateRuntime(activeSessionId, (r) => ({ ...r, routedTier: null, routedTarget: null, routedReasons: null }));
  }

  /**
   * Sélection d'un agent (section LLM, au-dessus de « Moteur ») : applique
   * moteur/modèle (si non `null`)/mode de permission — les instructions et
   * `maxTurns` sont relus depuis `selectedAgent` au moment de l'envoi (voir
   * `sendViaClaudeEngine`/`sendViaNeutralEngine`), pas recopiés ici. `""` =
   * retour au mode manuel (`clearAgentSelection`).
   */
  function handleAgentSelectChange(value: string) {
    if (streaming) return;
    if (!value) {
      setSelectedAgentKey(null);
      return;
    }
    const sep = value.indexOf("::");
    const scope = value.slice(0, sep) as AgentScope;
    const name = value.slice(sep + 2);
    const agent = projectAgents.find((a) => a.scope === scope && a.name === name);
    if (!agent) return;
    setSelectedAgentKey({ name: agent.name, scope: agent.scope });
    // T-080 — un agent `engine: auto` n'a plus de routeur derrière lui : il
    // part sur l'abonnement au modèle par défaut réglé dans Configuration.
    if (agent.engine === "auto") {
      setEngineProviderId(null);
      setModel(modeleDefaut);
    } else {
      setEngineProviderId(agent.engine === "neutral" ? agent.provider : null);
      if (agent.model !== null) setModel(agent.model);
      // Config explicite = override : le prochain envoi ne re-route pas.
      clearRoutedAffinity();
    }
    setPermissionMode(agent.permissionMode);
    // Le moteur neutre ne supporte pas les pièces jointes (voir le contrat) : on ne garde
    // jamais un brouillon en attente pour le mauvais moteur.
    if (agent.engine !== "claude") clearAttachments();
  }

  /** Retombe en mode manuel : les champs restent aux dernières valeurs appliquées, mais redeviennent éditables. */
  function clearAgentSelection() {
    if (streaming) return;
    setSelectedAgentKey(null);
  }

  /** Geste de l'utilisateur : le choix de compte est posé SUR la session active (jamais recopié depuis l'état d'affichage par une sauvegarde tardive). */
  function choisirCompte(compte: CompteClaude | null) {
    setCompteChoisi(compte);
    setSessions(avecCompteMoteur(sessionsRef.current, activeSessionIdRef.current, compte));
  }

  /** Bascule de moteur depuis le sélecteur toolbar : réinitialise le modèle (repris par `loadNeutralModels` si moteur neutre). */
  function handleEngineChange(value: string) {
    if (streaming || selectedAgent !== null) return;
    const { providerId: next, compte: choix } = lireChoixMoteur(value);
    if (choix) choisirCompte(compteAPersister(choix, resoudreCompteSession(null, defautProjet, comptes).compte));
    // Changer de COMPTE (Claude → Claude) ne touche pas au modèle ; changer de moteur le réinitialise.
    if (!(next === null && engineProviderId === null)) setModel(next === null ? modeleDefaut : "");
    setEngineProviderId(next);
    // R2 — changer de moteur = choix explicite : l'affinité de routage tombe.
    clearRoutedAffinity();
    if (next === null) {
      setNeutralModels([]);
      setNeutralModelsState("idle");
      setNeutralModelsError("");
    } else {
      // Bascule vers le moteur neutre : pas de pièces jointes possibles (voir le contrat).
      clearAttachments();
    }
  }

  /**
   * Crée une nouvelle session d'historique pour le projet courant — l'ancienne
   * reste consultable dans le panneau « Sessions ». Renvoie `false` si refusée
   * (run en cours, ou aucun projet sélectionné) — voir `AgentPageHandle.newSession`,
   * qui s'appuie sur cette même fonction depuis le raccourci global Ctrl+N.
   */
  function handleNewSession(): boolean {
    if (!selectedProjectId) return false;
    // Session courante déjà vierge (aucun tour, titre jamais personnalisé) :
    // en créer une seconde ne ferait qu'empiler des « Nouvelle session »
    // identiques dans l'historique. On réutilise celle-ci.
    const current = sessions.find((s) => s.id === activeSessionId);
    if (current && turns.length === 0 && !current.titleCustom) {
      // Son onglet a pu être fermé (Ctrl+Suppr) : il faut le rouvrir, sinon
      // « + »/Ctrl+N resteraient sans effet visible.
      if (!openConversationIds.includes(current.id)) {
        ensureRuntime(current);
        setOpenConversationIds((prev) => [...prev, current.id]);
      }
      setActiveTab(convTabId(current.id));
      // Réutilisation après un Ctrl+K : l'utilisateur repart sur une session
      // « neuve » — le bandeau d'annulation du vidage n'a plus sa place (un
      // « Annuler » ici ressusciterait les anciens tours dans ce qu'il
      // considère comme une conversation vierge).
      setClearedNotice(false);
      clearedBackupRef.current = null;
      focusComposer();
      return true;
    }
    const liveSessions = buildLiveSessions();
    const fresh: ProjectSession = { ...freshSession(), engine: moteurNouvelleSession(engineProviderId, model, modeleDefaut) }; setModel(fresh.engine.model);
    setCompteChoisi(null); // une nouvelle session repart du défaut de son projet
    // Purge des sessions vides laissées par d'anciennes créations répétées —
    // en épargnant celles ouvertes en onglet (les fermer sous les pieds de
    // l'utilisateur serait brutal) et celles en cours de streaming.
    const kept = liveSessions.filter(
      (s) =>
        s.id === activeSessionId ||
        s.turns.length > 0 ||
        s.titleCustom ||
        openConversationIds.includes(s.id) ||
        runtimes.consulter(s.id)?.streaming === true,
    );
    const nextSessions = [...kept, fresh];
    runtimes.poser(fresh.id, freshRuntime());
    setSessions(nextSessions);
    setActiveSessionId(fresh.id);
    // Ouverte dans un NOUVEL onglet, à la suite : les conversations déjà
    // ouvertes le restent (c'est tout l'objet des onglets multiples).
    setOpenConversationIds((prev) => [...prev, fresh.id]);
    setActiveTab(convTabId(fresh.id));
    setConfirmDeleteSessionId(null);
    setClearedNotice(false);
    setSelectedAgentKey(null);
    clearAttachments();
    persistProject(selectedProjectId, nextSessions, fresh.id);
    focusComposer();
    return true;
  }

  /**
   * Vide les tours de la session ACTIVE, sans en créer de nouvelle — la
   * session garde son id, son titre et sa config LLM (moteur/modèle/agent).
   * Utilisée par le raccourci global Ctrl+K (voir `AgentPageHandle.clearConversation`
   * dans App.tsx) : contrairement à `handleNewSession`, aucune entrée
   * supplémentaire n'apparaît dans le panneau « Sessions ». Renvoie `false`
   * si refusée (run en cours, ou aucun projet sélectionné).
   */
  /**
   * Place le curseur dans le composeur. `requestAnimationFrame` : appelé juste
   * après un changement d'onglet/de page, le textarea peut ne pas être encore
   * visible (slot masqué) — un focus posé trop tôt serait ignoré.
   */
  function focusComposer() {
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function clearConversation(): boolean {
    if (!selectedProjectId || !activeSessionId) return false;
    if (streaming) {
      // Refus silencieux inacceptable au clavier (Ctrl+K) : sans retour
      // visible, l'utilisateur croit que « vider » est cassé (même principe
      // que closeConversationTab).
      setOpenFilesNotice("Conversation en cours : arrêtez le tour avant de la vider.");
      return false;
    }
    // Vider écrase ET persiste : sans filet, les messages seraient perdus sans
    // recours. On mémorise l'état d'avant pour permettre une annulation
    // immédiate (bandeau « Annuler »), ce qui évite une modale de confirmation
    // à chaque Ctrl+K. `convId` : voir la déclaration de `clearedBackupRef`.
    clearedBackupRef.current = {
      convId: activeSessionId,
      turns,
      sessionId,
      routedTier: activeRuntime.routedTier,
      routedTarget: activeRuntime.routedTarget,
    };
    // R2 — conversation vidée = repart de zéro : le prochain envoi en Auto re-route.
    updateRuntime(activeSessionId, (r) => ({
      ...r,
      turns: [],
      sessionId: null,
      mcpUsage: {},
      routedTier: null,
      routedTarget: null,
      routedReasons: null,
    }));
    const liveSessions = buildLiveSessions();
    setSessions(liveSessions);
    setConfirmDeleteSessionId(null);
    persistProject(selectedProjectId, liveSessions, activeSessionId);
    setClearedNotice(true);
    focusComposer();
    return true;
  }

  /**
   * Restaure la conversation vidée juste avant (bandeau « Annuler ») — DANS la
   * conversation d'origine (`backup.convId`), qui peut ne plus être l'active.
   * Refus si elle a été supprimée entre-temps, ou si un tour y a redémarré
   * (écraser un stream en cours serait pire que de perdre l'annulation).
   */
  function undoClearConversation() {
    const backup = clearedBackupRef.current;
    if (!backup || !selectedProjectId) return;
    if (runtimes.consulter(backup.convId)?.streaming) return;
    clearedBackupRef.current = null;
    setClearedNotice(false);
    if (!sessions.some((s) => s.id === backup.convId)) return;
    updateRuntime(backup.convId, (r) => ({
      ...r,
      turns: backup.turns,
      sessionId: backup.sessionId,
      routedTier: backup.routedTier,
      routedTarget: backup.routedTarget,
    }));
    const liveSessions = buildLiveSessions();
    setSessions(liveSessions);
    persistProject(selectedProjectId, liveSessions, activeSessionId);
  }

  /**
   * Ouvre une session en onglet et l'active (ou la réactive si déjà ouverte).
   * Plus aucun verrou de streaming ici, contrairement à la version
   * mono-conversation : chaque conversation a son propre runtime, basculer
   * n'écrase donc plus l'état d'un tour en cours — c'est même l'intérêt des
   * onglets (partir travailler ailleurs pendant qu'un agent tourne).
   */
  function selectSession(id: string) {
    if (!selectedProjectId) return;
    const liveSessions = buildLiveSessions();
    setSessions(liveSessions);
    const target = liveSessions.find((s) => s.id === id);
    if (!target) return;
    // Amorce le runtime depuis la dernière copie connue UNIQUEMENT si cette
    // conversation n'a pas déjà un runtime vivant : réactiver l'onglet d'un
    // tour en cours ne doit jamais le réinitialiser.
    ensureRuntime(target);
    setActiveSessionId(id);
    setOpenConversationIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setActiveTab(convTabId(id));
    setOpenFilesNotice(null); // Il commente un geste, pas la conversation ouverte (T-090).
    setEngineProviderId(target.engine.providerId); setCompteChoisi(compteExplicite(target.engine));
    setModel(modelePourSession(target));
    // Même projet : `projectAgents` est déjà à jour, résolution immédiate.
    setSelectedAgentKey(resolveAgentSelection(target.selectedAgent, projectAgents));
    clearAttachments();
    setConfirmDeleteSessionId(null);
    // Le bandeau « Conversation vidée / Annuler » parle de la conversation
    // qu'on QUITTE : affiché sous une autre, il sème la confusion (l'undo est
    // ciblé, mais l'utilisateur ne peut pas le savoir).
    setClearedNotice(false);
    persistProject(selectedProjectId, liveSessions, id);
    focusComposer();
  }

  /** Renomme une session (titre personnalisé — n'est plus jamais recalculé automatiquement). */
  function renameSession(id: string, title: string) {
    if (!selectedProjectId) return;
    const trimmed = title.trim();
    if (!trimmed) return;
    const liveSessions = buildLiveSessions().map((s) =>
      s.id === id ? { ...s, title: trimmed, titleCustom: true } : s,
    );
    setSessions(liveSessions);
    persistProject(selectedProjectId, liveSessions, activeSessionId);
  }

  /** Supprime une session (définitif — confirmation à la charge de l'appelant, voir le panneau « Sessions »). */
  function deleteSession(id: string) {
    // Refus si CETTE conversation a un tour en cours (les autres peuvent
    // continuer de streamer sans que ça pose problème).
    if (!selectedProjectId || runtimes.consulter(id)?.streaming) return;
    const liveSessions = buildLiveSessions();
    const remaining = liveSessions.filter((s) => s.id !== id);
    const finalSessions = remaining.length > 0 ? remaining : [freshSession()];
    runtimes.oublier(id); archiverFilsDistants(id); // T-180 : sessions distantes sur relais
    setSessions(finalSessions);
    const nextOpen = openConversationIds.filter((c) => c !== id && finalSessions.some((s) => s.id === c));
    setOpenConversationIds(nextOpen);
    if (id === activeSessionId) {
      setClearedNotice(false);
      const nextActive = finalSessions.find((s) => s.id === nextOpen[nextOpen.length - 1]) ?? finalSessions[0];
      ensureRuntime(nextActive);
      setActiveSessionId(nextActive.id);
      setOpenConversationIds(nextOpen.includes(nextActive.id) ? nextOpen : [...nextOpen, nextActive.id]);
      setActiveTab(convTabId(nextActive.id));
      setEngineProviderId(nextActive.engine.providerId); setCompteChoisi(compteExplicite(nextActive.engine));
      setModel(modelePourSession(nextActive));
      setSelectedAgentKey(resolveAgentSelection(nextActive.selectedAgent, projectAgents));
      persistProject(selectedProjectId, finalSessions, nextActive.id);
    } else {
      persistProject(selectedProjectId, finalSessions, activeSessionId);
    }
  }

  /**
   * Ferme l'onglet d'une conversation SANS la supprimer (elle reste dans le
   * panneau « Sessions »). Son runtime est abandonné : ses tours viennent
   * d'être recopiés dans `sessions` par `buildLiveSessions`. Un tour en cours
   * serait perdu de vue, donc on refuse tant qu'il streame.
   */
  function closeConversationTab(id: string) {
    if (!selectedProjectId) return;
    if (runtimes.consulter(id)?.streaming) {
      // Refus silencieux inacceptable au clavier (Ctrl+Suppr) : l'utilisateur
      // ne verrait rien se passer. Le bouton « × » est lui déjà désactivé.
      setOpenFilesNotice("Conversation en cours : arrêtez le tour avant de fermer son onglet.");
      return;
    }
    setOpenFilesNotice(null);
    closeConversationTabs([id]);
  }

  /**
   * Ferme PLUSIEURS onglets d'un coup — les lots du menu contextuel (« fermer
   * les autres », « à droite », « toutes ») ; la fermeture unitaire ci-dessus
   * n'en est qu'un cas à un élément, pour qu'il n'existe jamais deux façons de
   * fermer un onglet.
   *
   * Pas de boucle sur la version unitaire : chaque passage lit
   * `openConversationIds`/`activeSessionId` dans l'état React, qui ne bouge
   * pas avant le rendu suivant — le deuxième onglet du lot rouvrirait le
   * premier. Tout se décide donc ici, en une passe, sur l'état courant.
   *
   * Le bandeau n'est PAS touché : `BarreOnglets` vient d'y écrire ce que le
   * lot a conservé (tour en cours), et l'effacer ferait de ces survivants un
   * échec muet.
   */
  function closeConversationTabs(ids: readonly string[]) {
    if (!selectedProjectId) return;
    // Garde de dernier recours : un tour peut avoir démarré entre l'ouverture
    // du menu et le clic.
    const partants = ids.filter((id) => runtimes.consulter(id)?.streaming !== true);
    if (partants.length === 0) return;
    const liveSessions = buildLiveSessions();
    setSessions(liveSessions);
    for (const id of partants) runtimes.oublier(id);
    const nextOpen = openConversationIds.filter((c) => !partants.includes(c));
    setOpenConversationIds(nextOpen);

    // Conversation qui devient active : inchangée si le lot l'épargne, sinon
    // le plus proche voisin de GAUCHE encore ouvert (voir ongletApresFermeture
    // — il faut sauter ceux que le même lot emporte).
    let nextActiveId = activeSessionId;
    if (partants.includes(activeSessionId)) {
      // Bascule de conversation active : le bandeau « Conversation vidée /
      // Annuler » parlait de celle qu'on quitte (voir selectSession).
      setClearedNotice(false);
      const voisin = ongletApresFermeture(openConversationIds, activeSessionId, partants);
      const target = voisin ? liveSessions.find((s) => s.id === voisin) : undefined;
      if (target) {
        ensureRuntime(target);
        nextActiveId = target.id;
        setActiveSessionId(target.id);
        setActiveTab(convTabId(target.id));
        setEngineProviderId(target.engine.providerId); setCompteChoisi(compteExplicite(target.engine));
        setModel(modelePourSession(target));
        setSelectedAgentKey(resolveAgentSelection(target.selectedAgent, projectAgents));
      } else {
        // Dernier onglet de conversation fermé : on en rouvre aussitôt un
        // vierge plutôt que de laisser l'écran vide — même effet visible que
        // Ctrl+K, mais non destructif (les conversations fermées restent dans
        // le panneau « Sessions »). Sans cela l'utilisateur se retrouvait sans
        // conversation ET sans moyen d'en rouvrir une.
        const fresh: ProjectSession = { ...freshSession(), engine: moteurNouvelleSession(engineProviderId, model, modeleDefaut) }; setModel(fresh.engine.model);
        setCompteChoisi(null);
        // Purge des sessions vides au passage (celles qu'on vient de fermer si
        // elles n'avaient aucun tour), comme le fait `handleNewSession`.
        const kept = liveSessions.filter(
          (s) => s.turns.length > 0 || s.titleCustom || runtimes.consulter(s.id)?.streaming === true,
        );
        const withFresh = [...kept, fresh];
        runtimes.poser(fresh.id, freshRuntime());
        setSessions(withFresh);
        setOpenConversationIds([fresh.id]);
        setActiveSessionId(fresh.id);
        setActiveTab(convTabId(fresh.id));
        setSelectedAgentKey(null);
        clearAttachments();
        persistProject(selectedProjectId, withFresh, fresh.id);
        focusComposer();
        return;
      }
    }
    persistProject(selectedProjectId, liveSessions, nextActiveId);
  }

  /** Conversation suivante/précédente dans la barre d'onglets (Ctrl+Tab / Ctrl+Maj+Tab). */
  function cycleConversation(direction: 1 | -1) {
    const suivant = prochainOnglet(openConversationIds, activeSessionId, direction);
    if (suivant) selectSession(suivant);
  }

  function startEditSessionTitle(session: ProjectSession) {
    if (streaming) return;
    setEditingSessionId(session.id);
    setEditingSessionTitle(session.title);
  }

  function cancelEditSessionTitle() {
    sessionTitleSkipBlurRef.current = true;
    setEditingSessionId(null);
  }

  function commitEditSessionTitle() {
    if (sessionTitleSkipBlurRef.current) {
      // Provient du `blur` déclenché par le démontage du champ sur Échap : ignoré.
      sessionTitleSkipBlurRef.current = false;
      return;
    }
    if (!editingSessionId) return;
    const id = editingSessionId;
    const value = editingSessionTitle;
    setEditingSessionId(null);
    renameSession(id, value);
  }


  /*
   * Envoi et moteurs — TOUT le chemin chaud (handleSend, claude.start /
   * neutral.start, routage Auto descendant, bandeau de débord) vit dans
   * envoiProjet.ts ; la page ne fournit que son état et ses écritures.
   * La fabrique est rappelée à chaque rendu, exactement comme l'étaient les
   * fonctions qu'elle remplace : chaque tour capture l'état du rendu qui l'a
   * lancé, et écrit ensuite UNIQUEMENT via convId dans les runtimes.
   */
  const { handleSend, reposerPiecesOrphelines } = creerEnvoiProjet({
    activeSessionId,
    cwd,
    selectedProjectId,
    selectedProjectIdRef,
    fournisseurs: providers,
    streaming,
    sessionId,
    turns,
    model,
    effort,
    engineProviderId,
    compteClaude: { courant: compteClaude, attente: compteAttente, resoudre: async () => (await compteAuDepart(compteChoisi, defautProjet)).compte },
    permissionMode,
    selectedAgent,
    attachments,
    attachmentsPending,
    knowledgeMode,
    indexConnaissancesPret: knowledgeIdx?.exists === true,
    injectedKnowledge,
    getRuntime,
    updateRuntime,
    updateTurnsFor,
    autoAllowToolsRef,
    injectorsRef, pushesEnCoursRef, piecesARenvoyerRef,
    setPermissionQueue: demandes.setFile,
    appliquerChoixModele,
    fermerMenuSlash: () => setSlashMenu((m) => ({ ...m, open: false })),
    signalerMcpInit: () => setMcpReloadToken((n) => n + 1),
    rafraichirConnaissancesAuto: relireAutoKnowledge,
    setAttachmentsError,
    clearAttachments,
    restoreAttachments,
    collerEnBas,
    buildLiveSessions,
    setSessions,
    persistProject,
    persistBackgroundConversation,
    titrerSession,
  });

  /**
   * T-204 — Envoi depuis le composeur (Entrée, bouton « Envoyer »). « /clear »
   * n'est PAS transmis au CLI : en mode SDK il ne vide rien côté IAction (le
   * tour suivant reprend la même session, transcript intact). Il déclenche
   * le même vidage que Ctrl+K (session repartie de zéro, bandeau « Annuler »).
   * Si le vidage est refusé (tour en cours), le brouillon reste en place.
   */
  function envoyerDepuisComposeur() {
    if (getLiveDraft().trim() === "/clear") {
      if (clearConversation()) setDraft("");
      return;
    }
    void handleSend();
  }

  // T-231 — fermeture demandée par l'agent : l'onglet part quand le tour est fini et la file vide (fermetureDemandee.ts). AVANT le drainage ci-dessous, pour que la file passe d'abord. Le bandeau est posé APRÈS closeConversationTabs, qui n'y touche pas.
  useEffect(() => {
    const ids = conversationsAFermer(openConversationIds, (id) => runtimes.consulter(id));
    if (ids.length) { closeConversationTabs(ids); setOpenFilesNotice(messageFermetureAgent(ids.length)); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtimeTick, openConversationIds]);

  // Fin de tour : si des messages ont été mis en file pendant que l'agent
  // travaillait, on envoie le PREMIER automatiquement — les suivants partiront
  // aux fins de tour suivantes, un par un. `streaming` vient de repasser à
  // false ; handleSend(override) ne re-file pas et lance le tour suivant.
  useEffect(() => {
    if (streaming || !activeSessionId) return;
    const pending = getRuntime(activeSessionId).queuedPrompts[0];
    if (!pending || !cwd) return;
    updateRuntime(activeSessionId, (r) => ({ ...r, queuedPrompts: r.queuedPrompts.slice(1), fermetureDemandee: null })); // T-231 : un message qui part annule la fermeture
    void handleSend(pending);
    // Dépendances : `runtimeTick` (toute écriture de runtime, y compris la fin
    // d'un tour d'ARRIÈRE-PLAN) et `activeSessionId` (retour sur un onglet).
    //
    // Ne dépendre que de `streaming` perdait des messages : un tour finissant
    // en arrière-plan ne change pas le `streaming` de la conversation active,
    // et revenir sur l'onglet concerné ne le changeait pas davantage
    // (false → false). Le message restait « En file » indéfiniment, sans aucun
    // tour en cours pour le libérer.
    //
    // Limite assumée : la file d'une conversation d'arrière-plan part quand on
    // y revient, pas avant. `handleSend` fige sa cible sur la conversation
    // ACTIVE (voir son en-tête) et les réglages du composeur — modèle, agent,
    // mode de permission — sont ceux de la page ; envoyer « à distance »
    // exigerait de les capturer par conversation. Le message n'est plus perdu,
    // c'est ce qui compte ; l'envoi différé reste explicable à l'utilisateur,
    // la pastille « En file » étant visible sur l'onglet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming, runtimeTick, activeSessionId]);

  // T-120 — battement du réveil (§5). La bascule est ce qui fait PARTIR le
  // tour : le drainage ci-dessus ne draine que la conversation active (voir
  // useReveil.ts). `activeSessionIdRef` et pas `activeSessionId` : la
  // minuterie est montée une fois, la valeur de rendu y serait figée.
  useBattementReveil(runtimes, (convId) => {
    if (activeSessionIdRef.current !== convId) selectSession(convId);
  });

  async function handleAbort() {
    if (!activeSessionId) return;
    const runtime = getRuntime(activeSessionId);
    if (!runtime.streaming && !runtime.activeRequestId) return;
    // Arrêter = tout stopper : on abandonne aussi les messages éventuellement en
    // file (sinon ils partiraient juste après l'interruption, effet surprenant).
    reposerPiecesOrphelines(activeSessionId, null, "File vidée par l'arrêt"); // T-183 : pièces rangées → tiroir
    updateRuntime(activeSessionId, (r) => ({ ...r, queuedPrompts: [], fermetureDemandee: null })); // l'arrêt annule aussi la fermeture demandée (T-231)
    // Tour encore en phase de PRÉ-ENVOI (routage Auto, lecture des
    // connaissances) : aucune requête moteur à abandonner côté sidecar — on
    // lève le drapeau, le point de contrôle de `handleSend` annulera le tour
    // avant tout envoi (message reposé dans le composeur).
    if (!runtime.activeRequestId) {
      updateRuntime(activeSessionId, (r) => ({ ...r, preSendAbort: true }));
      return;
    }
    try {
      if (runtime.activeEngine === "neutral") {
        await neutralAbort(runtime.activeRequestId);
      } else {
        await claudeAbort(runtime.activeRequestId);
      }
    } catch {
      // best effort : le `done` du tour en cours gère l'état final du tour
    }
  }

  /** Rendre la main pendant l'attente des tâches de fond : claude.release clôt
      le tour proprement (le done livre le résultat déjà connu) ; contrairement
      à Arrêter, les messages en file partent ensuite normalement. */
  /**
   * T-207 — l'agent a changé de modèle/d'effort (ou l'utilisateur annule) : les
   * sélecteurs de la conversation `convId` prennent `choix`, comme un choix
   * manuel (persisté de même). Conversation en arrière-plan : seule la config
   * persistée de SA session bouge — les sélecteurs affichés sont ceux d'une
   * autre, et l'effort n'est pas un état par session.
   */
  function appliquerChoixModele(convId: string, choix: ChoixModele) {
    if (convId === activeSessionIdRef.current) {
      setModel(choix.model);
      setEffort(choix.effort);
      return;
    }
    setSessions((prev) =>
      prev.map((s) => (s.id === convId ? { ...s, engine: fusionnerMoteur(s.engine, s.engine.providerId, choix.model) } : s)),
    );
  }

  /**
   * T-207 — « Annuler » du bandeau de changement de modèle : remet modèle et
   * effort d'AVANT dans les sélecteurs, et, si le tour tourne encore, rappelle
   * aussi le moteur (`claude.setModel`) — sinon l'effet est pour le prochain tour.
   */
  async function annulerChangementModele(turnId: string) {
    const convId = activeSessionIdRef.current;
    const changement = turnsRef.current.find((t) => t.id === turnId)?.changementModele;
    if (!changement || changement.annule) return;
    appliquerChoixModele(convId, choixApresAnnulation(changement));
    updateTurnsFor(convId, (prev) => withChangementAnnule(prev, turnId));
    const requestId = getRuntime(convId).activeRequestId;
    if (!requestId) return;
    try {
      const applique = await claudeSetModel(requestId, changement.from, effortPourAnnulation(changement));
      if (!applique) return; // le tour s'est fini entre-temps : le sélecteur vaut pour le prochain
    } catch (err) {
      setOpenFilesNotice(`Annulation du changement de modèle : le moteur a refusé (${err instanceof Error ? err.message : String(err)}). Le sélecteur est revenu en arrière, pas le tour en cours.`);
    }
  }

  async function handleReleaseBackground() {
    if (!activeSessionId) return;
    const runtime = getRuntime(activeSessionId);
    if (!runtime.activeRequestId) return;
    try {
      await claudeRelease(runtime.activeRequestId);
    } catch {
      // best effort : le `done` du tour en cours gère l'état final du tour
    }
  }

  /* ---------- Voix du composeur (voir useVoiceComposer.ts) ---------- */

  /*
   * Dictée ponctuelle et mode conversation, MUTUALISÉS avec la page Chat : ce
   * hook porte toute la machinerie (micro, transcription, envoi, lecture,
   * garde-fous), la page ne fournit que ses propres accès au fil et à l'envoi.
   */
  const voice = useVoiceComposer({
    pageLabel: "Projets",
    pageVisible,
    micDeviceId,
    conversation: conversationConfig,
    // `handleSend` ne résout qu'à la fin du tour (elle attend `done`) : c'est
    // ce que le mode conversation attend pour enchaîner lecture puis reprise
    // de l'écoute. Sans projet sélectionné, elle ne fait rien — d'où
    // `notSentNotice` ci-dessous.
    send: (text) => handleSend(text),
    isBusy: () => streaming,
    turnCount: () => turnsRef.current.length,
    lastReplyText: () => texteLuDuDernierTour(turnsRef.current, "done"),
    // Tour EN COURS d'écriture : `turnsRef` est tenu à jour de façon synchrone
    // par `updateTurns`, on lit donc le tour en construction sans rendu ni effet
    // supplémentaire. Même règle qu'à la fin (`spokenTextOfTurn`) : seuls les
    // blocs de texte sont lus, jamais les appels d'outils ni le raisonnement.
    streamingReplyText: () => texteLuDuDernierTour(turnsRef.current, "streaming"),
    notSentNotice: "Message non envoyé : vérifiez le projet sélectionné.",
    appendToDraft: (text) => {
      if (activeSessionId) {
        updateRuntime(activeSessionId, (r) => ({ ...r, draft: r.draft ? `${r.draft} ${text}` : text }));
      }
      // Le menu « / » n'est piloté que par la saisie clavier (`updateSlashMenu`) :
      // un texte dicté ne doit ni l'ouvrir, ni le laisser ouvert sur un
      // fragment devenu caduc.
      setSlashMenu(menuFerme);
    },
    // Envoi par mot-clé : le brouillon rendu est celui que l'utilisateur voit
    // (dicté ET tapé), et il est vidé — c'est lui qui part.
    takeDraft: () => {
      if (!activeSessionId) return "";
      const draft = getRuntime(activeSessionId).draft;
      if (draft) updateRuntime(activeSessionId, (r) => ({ ...r, draft: "" }));
      return draft;
    },
    focusComposer: () => focusComposer(),
  });

  /* ---------- Menu « / » du composeur (slash-commands/skills du projet) ---------- */

  /** Recalcule l'état du menu « / » à partir du texte et de la position du curseur (appelé à chaque frappe). */
  function updateSlashMenu(text: string, cursor: number) {
    setSlashMenu((m) => menuApresFrappe(m, slashCommands, text, cursor));
  }

  /** Insère « /name » (remplace le fragment « /frag » courant), ferme le menu, replace le curseur juste après l'espace. */
  function applySlashCommand(cmd: SlashCommandInfo) {
    // Brouillon vif : le menu se pilote à la frappe, dont le rendu retarde.
    const { texte, curseur } = insererCommandeSlash(getLiveDraft(), slashMenu, cmd);
    pendingCursorRef.current = curseur;
    setDraft(texte);
    setSlashMenu((m) => ({ ...m, open: false }));
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (handleUndoKey(e)) return;
    if (slashMenu.open) {
      const matches = matchSlashCommands(slashCommands, slashMenu.fragment);
      if (matches.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setSlashMenu((m) => ({ ...m, selected: (m.selected + 1) % matches.length }));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setSlashMenu((m) => ({ ...m, selected: (m.selected - 1 + matches.length) % matches.length }));
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          applySlashCommand(matches[slashMenu.selected] ?? matches[0]);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setSlashMenu((m) => ({ ...m, open: false }));
          return;
        }
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      envoyerDepuisComposeur();
    }
  }

  /* ---------- Onglets fichier (arborescence + éditeur) ---------- */

  function loadFileInto(path: string, opts?: { onErrorCloseTab?: boolean }) {
    fsReadFile(path)
      .then((fc) => setOpenFiles((prev) => ongletLu(prev, path, fc)))
      .catch((err: unknown) => {
        if (opts?.onErrorCloseTab) {
          // Onglet restauré (Lot 3, relecture paresseuse) dont le fichier
          // est introuvable/illisible (déplacé, supprimé…) : on ferme
          // l'onglet silencieusement plutôt que d'afficher une erreur pour
          // un fichier que l'utilisateur n'a pas explicitement rouvert.
          pendingLazyLoadsRef.current.delete(path);
          setOpenFiles((prev) => prev.filter((f) => f.path !== path));
          setActiveTab((current) => (current === path ? "conversation" : current));
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        setOpenFiles((prev) => ongletModifie(prev, path, { kind: "error", errorMessage: message }));
      });
  }

  /** Déclenche la relecture réelle d'un onglet restauré, la première fois qu'il devient actif. */
  function triggerLazyLoad(path: string) {
    if (path === "conversation" || !pendingLazyLoadsRef.current.has(path)) return;
    pendingLazyLoadsRef.current.delete(path);
    loadFileInto(path, { onErrorCloseTab: true });
  }

  /** `setActiveTab` + relecture paresseuse si cet onglet vient d'être restauré du disque. */
  function applyActiveTab(path: string) {
    setActiveTab(path);
    triggerLazyLoad(path);
  }

  // Raccourcis d'ONGLETS de conversation, écouteur LOCAL à cette page :
  // l'écouteur global de App.tsx ne connaît pas ces onglets, et ni Tab ni
  // Suppr n'y sont captés — aucun conflit avec les raccourcis globaux
  // (Ctrl+N/P/H/K/T/L, Ctrl+1..6, Ctrl+Maj+P).
  //   Ctrl+Tab / Ctrl+Maj+Tab : conversation suivante / précédente
  //   Ctrl+Suppr             : ferme l'onglet courant (l'historique est
  //                            CONSERVÉ — la conversation reste dans le
  //                            panneau « Sessions », seule sa suppression
  //                            définitive y est possible, avec confirmation)
  useEffect(() => {
    // Les six pages restent montées en permanence (voir App.tsx) : sans la
    // garde `pageVisible`, ces raccourcis agiraient AUSSI depuis les autres
    // pages — la page Chat ayant désormais ses propres onglets et le même
    // écouteur, Ctrl+Tab y cyclerait invisiblement les onglets de Projets.
    if (!pageVisible) return;
    // `globalThis.KeyboardEvent` : le `KeyboardEvent` non qualifié désigne
    // ici celui de React (importé en tête de fichier), incompatible avec
    // `addEventListener`.
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === "Tab") {
        e.preventDefault();
        cycleConversation(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === "Delete" && !e.shiftKey && activeSessionId && isConvTab(activeTab)) {
        e.preventDefault();
        closeConversationTab(activeSessionId);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // Ces fonctions lisent `openConversationIds`/`activeSessionId`/`activeTab` :
    // on réattache l'écouteur quand ils changent plutôt que de passer par des
    // refs, la liste d'onglets étant petite et rarement modifiée.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openConversationIds, activeSessionId, activeTab, pageVisible]);

  function handleOpenFile(path: string, name: string) {
    setOpenFilesNotice(null);
    if (openFiles.some((f) => f.path === path)) {
      applyActiveTab(path);
      return;
    }
    let files = openFiles;
    if (files.length >= MAX_OPEN_FILES) {
      const evictIdx = files.findIndex((f) => !f.dirty);
      if (evictIdx === -1) {
        setOpenFilesNotice("Fermez un onglet modifié avant d'en ouvrir un nouveau (max 6).");
        return;
      }
      files = files.filter((_, i) => i !== evictIdx);
    }
    const loadingEntry = ongletEnChargement(path, name);
    setOpenFiles([...files, loadingEntry]);
    setActiveTab(path);
    loadFileInto(path);
  }

  /* Wrappers à identité STABLE pour les composants mémoïsés (AgentTurnView /
     AgentBlockView / Markdown) : la dernière implémentation vit dans un ref,
     le useCallback sans dépendance garde la même référence à vie — sans quoi
     le memo serait inopérant (nouvelle fonction à chaque rendu). */
  const fileRefImpl = useRef<(ref: string, forcer?: ForcageOuverture) => void>(() => {});
  fileRefImpl.current = (ref, forcer) => void handleFileRef(ref, forcer);
  const stableFileRef = useCallback((ref: string, forcer?: ForcageOuverture) => fileRefImpl.current(ref, forcer), []);
  const releaseBackgroundImpl = useRef<() => void>(() => {});
  releaseBackgroundImpl.current = () => void handleReleaseBackground();
  const stableReleaseBackground = useCallback(() => releaseBackgroundImpl.current(), []);
  const annulerChangementModeleImpl = useRef<(turnId: string) => void>(() => {});
  annulerChangementModeleImpl.current = (turnId) => void annulerChangementModele(turnId);
  const stableAnnulerChangementModele = useCallback((turnId: string) => annulerChangementModeleImpl.current(turnId), []);
  const annulerCompactionImpl = useRef<(turnId: string) => void>(() => {}); // T-216 — « Annuler » de l'avis de compactage
  annulerCompactionImpl.current = (turnId) => updateRuntime(activeSessionIdRef.current, (r) => annulerCompactionDemandee(r, turnId));
  const stableAnnulerCompaction = useCallback((turnId: string) => annulerCompactionImpl.current(turnId), []);

  /*
   * Clic sur une référence citée dans la transcription. Toute la décision vit
   * dans refFichier.ts (T-024/T-049/T-105) : classement du chemin, registre
   * d'applications, repli sur la recherche par nom puis sur les répertoires
   * vus dans le fil. Ici, l'adaptation au monde réel — le disque, l'éditeur,
   * l'encart d'avis.
   */
  async function handleFileRef(ref: string, forcer?: ForcageOuverture) {
    if (!cwd) return;
    await ouvrirReference(ref, {
      cwd,
      turns,
      apps,
      forcer,
      ...sondesDisque,
      ouvrirDansEditeur: handleOpenFile,
      ouvrirDansApp: openExternal,
      avis: setOpenFilesNotice,
    });
  }

  /** Fermeture unitaire d'un onglet de fichier (« × », clic milieu, item « Fermer »). */
  async function closeFileTab(path: string) {
    const file = openFiles.find((f) => f.path === path);
    if (file?.dirty && !(await confirmer(`Fermer ${file.name} sans enregistrer les modifications ?`))) return;
    closeFileTabs([path], { forcerModifie: true });
  }

  /**
   * Ferme plusieurs onglets de fichiers d'un coup (lots du menu contextuel).
   * Un fichier NON ENREGISTRÉ n'est jamais emporté par un lot : `BarreOnglets`
   * l'a déjà écarté, et la garde est répétée ici — cinq confirmations natives
   * d'affilée seraient invivables, et les avaler sans rien dire, pire.
   * `forcerModifie` n'est posé que par la voie unitaire, qui vient d'obtenir
   * la confirmation pour CE fichier-là.
   */
  function closeFileTabs(paths: readonly string[], options?: { forcerModifie?: boolean }) {
    const partants = paths.filter(
      (p) => options?.forcerModifie === true || openFiles.find((f) => f.path === p)?.dirty !== true,
    );
    if (partants.length === 0) return;
    for (const path of partants) pendingLazyLoadsRef.current.delete(path);
    const restants = openFiles.filter((f) => !partants.includes(f.path));
    setOpenFiles(restants);
    if (partants.includes(activeTab)) {
      // Voisin de gauche encore ouvert, à défaut la conversation courante —
      // et surtout PAS un onglet qui n'existe pas : `agent-tabs__body` ne
      // rend alors ni éditeur ni fil, et l'écran reste blanc (T-110).
      const voisin = ongletApresFermeture(
        openFiles.map((f) => f.path),
        activeTab,
        partants,
      );
      if (voisin) applyActiveTab(voisin);
      else setActiveTab(activeSessionId ? convTabId(activeSessionId) : EMPTY_TAB);
    }
  }

  /**
   * Renommage réussi dans l'arbre (fichier OU dossier — voir FileTree.tsx) :
   * met à jour les onglets ouverts et les connaissances épinglées dont le
   * chemin correspond à `oldPath` OU commence par ce préfixe (renommage d'un
   * dossier contenant des fichiers ouverts/épinglés).
   */
  function handleFileRenamed(oldPath: string, newPath: string) {
    setOpenFiles((prev) => ongletsRenommes(prev, oldPath, newPath));
    setActiveTab((prev) => renamedPath(prev, oldPath, newPath));
    reecrirePins((list) => {
      let changed = false;
      const nextList = list.map((d) => {
        const path = renamedPath(d.path, oldPath, newPath);
        if (path === d.path) return d;
        changed = true;
        return { path, name: path.slice(path.lastIndexOf("/") + 1) || path };
      });
      return changed ? nextList : null;
    });
  }

  /**
   * Suppression réussie dans l'arbre (fichier OU dossier, DÉFINITIVE) : ferme
   * les onglets ouverts et retire les connaissances épinglées dont le chemin
   * correspond à `path` OU en est un descendant.
   */
  function handleFileDeleted(path: string) {
    setOpenFiles((prev) => ongletsSansChemin(prev, path));
    setActiveTab((prev) => (isUnderPath(prev, path) ? "conversation" : prev));
    reecrirePins((list) => {
      const nextList = list.filter((d) => !isUnderPath(d.path, path));
      return nextList.length === list.length ? null : nextList;
    });
  }

  function handleFileContentChange(path: string, content: string) {
    setOpenFiles((prev) => ongletModifie(prev, path, { content, dirty: true }));
  }

  async function handleSaveFile(path: string) {
    const file = openFiles.find((f) => f.path === path);
    if (!file || file.kind !== "text" || file.truncated || file.saving) return;
    setOpenFiles((prev) => ongletModifie(prev, path, { saving: true, saveError: null }));
    try {
      await fsWriteFile(path, file.content);
      setOpenFiles((prev) => ongletModifie(prev, path, { saving: false, dirty: false }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setOpenFiles((prev) => ongletModifie(prev, path, { saving: false, saveError: message }));
    }
  }

  async function handleReloadFile(path: string) {
    const file = openFiles.find((f) => f.path === path);
    if (!file) return;
    if (file.dirty && !(await confirmer(`Recharger ${file.name} et perdre les modifications non enregistrées ?`))) return;
    setOpenFiles((prev) => ongletModifie(prev, path, { kind: "loading", saveError: null }));
    loadFileInto(path);
  }

  // Ctrl+S / Cmd+S enregistre l'onglet fichier actif.
  //
  // Garde `pageVisible` OBLIGATOIRE : toutes les pages restent montées en
  // permanence (voir `.page-slot--hidden`, App.tsx), donc cet écouteur GLOBAL
  // vivait même page masquée. Un Ctrl+S tapé par réflexe depuis Chat ou
  // Configuration écrivait alors sur disque un fichier ouvert dans Projets —
  // à l'insu de l'utilisateur, y compris un contenu qu'il n'avait
  // volontairement pas enregistré. Le raccourci Ctrl+Tab de cette même page
  // portait déjà cette garde ; celui-ci l'avait oubliée.
  useEffect(() => {
    if (!pageVisible) return;
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (activeTab !== "conversation") void handleSaveFile(activeTab);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, openFiles, pageVisible]);

  /* ---------- Badges de détection (.iaction/CLAUDE.md/.claude) ---------- */

  // Reçoit les entrées racine du `fs_list_dir` déjà fait par FileTree — pas
  // de second appel dédié. Identité stable (deps vides) : entre dans la
  // dépendance du `loadRoot` de FileTree, un callback instable y
  // provoquerait un rechargement de l'arbre à chaque rendu d'AgentPage.
  const handleRootEntries = useCallback((entries: DirEntry[]) => {
    const find = (name: string) => entries.find((e) => e.name === name)?.path ?? null;
    setProjectBadges({
      iactionPath: find(".iaction"),
      claudeMdPath: find("CLAUDE.md"),
      claudeDirPath: find(".claude"),
    });
  }, []);

  // Changement de projet : on efface les badges le temps que FileTree
  // recharge sa racine et rappelle `handleRootEntries`.
  useEffect(() => {
    setProjectBadges({ iactionPath: null, claudeMdPath: null, claudeDirPath: null });
  }, [cwd]);

  // API impérative pour la palette Ctrl+Maj+P (voir CommandPalette.tsx) : cette
  // page reste seule propriétaire de `selectedProjectId`/de la Map d'état
  // par projet (voir le commentaire d'en-tête de fichier) ; App.tsx ne
  // reçoit qu'un moyen de déclencher une bascule et de savoir si elle a été
  // acceptée.
  useImperativeHandle(ref, () => ({
    requestSelectProject: (id: string) => {
      if (streaming || !projects.some((p) => p.id === id)) return false;
      // T-062 — bascule asynchrone (revendication) : le `true` dit « demande
      // recevable », pas « projet ouvert ». Un refus se voit dans le bandeau.
      void selectProject(id);
      return true;
    },
    getSelectedProjectPath: () => selectedProject?.path ?? null,
    newSession: () => handleNewSession(),
    clearConversation: () => clearConversation(),
    isStreaming: () => streaming,
    focusComposer: () => focusComposer(),
  }));

  const activeFile = isConvTab(activeTab) ? null : (openFiles.find((f) => f.path === activeTab) ?? null);

  // Roving tabindex (WAI-ARIA APG) : liste de sessions (↑/↓). Un seul élément
  // tabbable par collection — la session active (ou la plus récente), le
  // dernier focusé tant qu'on reste dans la collection. Celui des ONGLETS est
  // désormais tenu par BarreOnglets.tsx, avec la barre elle-même.
  const sessionsRoving = useRovingFocus<HTMLUListElement>({ selector: ".session-item__title" });
  const sortedSessions = sortByRecent(sessions);
  const tabbableSessionId = sortedSessions.some((s) => s.id === activeSessionId)
    ? activeSessionId
    : sortedSessions[0]?.id;

  // Aucun projet déclaré : écran d'accueil dédié plutôt que la page vide. Le
  // retour correspondant est TOUT EN BAS, après le dernier hook — voir
  // `ecranSansProjet` avant le rendu principal.
  const aucunProjet = projectsLoadState !== "loading" && projects.length === 0;

  // Écran étroit au premier affichage : les sections secondaires démarrent
  // repliées (voir spec « reste simple » — calculé une fois, pas ré-évalué
  // au redimensionnement ; `SidebarSection` n'utilise `defaultOpen` qu'à son
  // propre montage, un changement ultérieur de cette valeur est sans effet).
  const isCompactViewport = typeof window !== "undefined" && window.innerWidth <= 900;

  // Commandes affichées par le menu « / » du composeur, filtrées/triées par
  // `matchSlashCommands` (préfixe puis sous-chaîne) — vide tant que le menu
  // n'est pas ouvert.
  const slashMatches = slashMenu.open ? matchSlashCommands(slashCommands, slashMenu.fragment) : [];
  const contextSize = contextTokens(turns);
  const contextModel = model;
  // Encart « Contexte » de l'en-tête (voir contextBus.ts) : publié tant que
  // cette page vit, effacé au démontage pour ne pas laisser un chiffre orphelin.
  useEffect(() => {
    publishContext("agent", contextSize === null ? null : { model: contextModel, usedTokens: contextSize });
    return () => publishContext("agent", null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextSize, contextModel]);

  // Bouton « Compacter » de l'encart contexte (voir contextBus.ts) :
  // disponible hors tour en cours, sur une session du moteur Claude — l'action
  // envoie « /compact » au CLI (compaction native Claude Code), comme un tour
  // normal. Ref : handleSend est re-créée à chaque rendu, le handler
  // enregistré doit rester frais sans re-notifier le bus en boucle.
  const compactSendRef = useRef<() => void>(() => {});
  compactSendRef.current = () => {
    // Tour en cours : « /compact » part en FILE (jamais handleSend avec
    // argument ici — ce chemin contourne la file et lancerait un envoi
    // concurrent). Dédoublonné, et partagé avec l'outil `compacter` (T-216).
    if (!streaming) void handleSend(COMMANDE_COMPACT);
    else if (activeSessionId) updateRuntime(activeSessionId, avecCompactEnFile);
  };
  useEffect(() => {
    const available = Boolean(activeSessionId) && engineProviderId === null;
    registerCompactHandler("agent", available ? () => compactSendRef.current() : null);
    return () => registerCompactHandler("agent", null);
  }, [activeSessionId, engineProviderId]);

  /*
   * Écran « aucun projet » — placé ICI, après le DERNIER hook du composant.
   *
   * Il vivait plus haut, au milieu de la liste des hooks : trois d'entre eux
   * (publication de l'encart contexte, ref et enregistrement du bouton
   * « Compacter ») restaient derrière ce retour. Le premier rendu, projets
   * encore en chargement, les exécutait ; le rendu suivant, une fois constaté
   * qu'il n'y a aucun projet, sortait avant eux — React comptait moins de
   * hooks qu'au rendu précédent et interrompait toute l'interface
   * (« Rendered fewer hooks than expected », incident du 2026-08-07).
   *
   * C'était donc aussi un plantage de PREMIÈRE INSTALLATION : sans projet
   * déclaré, l'écran d'accueil tuait l'application au lieu de s'afficher.
   *
   * Règle : dans ce composant, aucun `return` avant la fin — tout garde-fou
   * d'affichage se calcule en booléen (ici `aucunProjet`) et se rend ici.
   */
  if (aucunProjet) {
    return <EcranSansProjet onGoToConfig={onGoToConfig} />;
  }

  return (
    <div className="page agent-page">
      <div className="agent-layout">
        <PanneauLateral cote="gauche">
          <SidebarSection id="project" title="Projet" defaultOpen={!isCompactViewport}>
            <div className="field">
              <label htmlFor="agent-project">Projet</label>
              <div className="sidebar-project-row">
                <Deroulant
                  id="agent-project"
                  value={selectedProjectId ?? ""}
                  disabled={streaming || projects.length === 0}
                  onChange={(v) => void selectProject(v)}
                >
                  {projects.length === 0 && <option value="">Aucun projet</option>}
                  {projects.map((p) => (
                    <option key={p.id} value={p.id} title={p.path}>
                      {p.name}
                    </option>
                  ))}
                </Deroulant>
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={onGoToConfig}
                  title="Déclarer un nouveau projet"
                  aria-label="Déclarer un nouveau projet"
                >
                  +
                </button>
              </div>
            </div>
            {selectedProject && <div className="sidebar-project-path">{selectedProject.path}</div>}
            {selectedProject && <BadgesProjet badges={projectBadges} onOpenClaudeMd={(c) => handleOpenFile(c, "CLAUDE.md")} />}
          </SidebarSection>

          <SidebarSection id="files" title="Fichiers" defaultOpen={!isCompactViewport}>
            <div className="sidebar-filetree">
              <FileTree
                rootPath={cwd}
                onOpenFile={handleOpenFile}
                onRootEntries={handleRootEntries}
                apps={apps}
                onPinKnowledge={pinKnowledge}
                onFileRenamed={handleFileRenamed}
                onFileDeleted={handleFileDeleted}
              />
            </div>
          </SidebarSection>

          {/* Les icônes du composeur vivent ICI depuis le 2026-09-05 : elles ne
              prennent plus de largeur dans la fenêtre principale, et
              `--extensible` étire la section jusqu'au bas de la colonne, où
              l'arborescence ne laissait qu'un blanc. Grisées hors conversation
              (onglet FICHIER : aucun composeur à alimenter) — sauf le réveil,
              qui porte sur la conversation active, pas sur l'onglet affiché. */}
          <SidebarSection id="outils" title="Outils" defaultOpen className="sidebar-section--extensible">
            <div className="sidebar-outils">
              <AttachmentPickerButton
                onFiles={(files) => addFiles(files)}
                disabled={streaming || !cwd || !attachmentsSupported || !isConvTab(activeTab)}
                title={attachmentsSupported ? "Joindre des fichiers" : "Pièces jointes disponibles uniquement avec le moteur Claude (abonnement)"}
              />
              <VoiceButtons voice={voice} disabled={!cwd || !isConvTab(activeTab)} />
              <BoutonArret streaming={streaming} onArreter={() => void handleAbort()} />
              <ReveilControl
                reveils={activeReveils} compte={compteClaude}
                historique={activeRuntime.reveilsHistorique}
                brouillon={draft}
                onEnregistrer={enregistrerReveil}
                onSupprimer={supprimerReveil}
              />
            </div>
          </SidebarSection>
        </PanneauLateral>

        <div className="agent-main__content">
          {/* Barre d'onglets — conversations, « + », fichiers ouverts. Le rendu,
              le roving tabindex, le clic milieu et le menu contextuel de
              fermeture en lot vivent dans BarreOnglets.tsx, partagé avec la
              page Chat ; cette page ne garde que ce qu'elle seule sait faire :
              fermer pour de bon (état de session, persistance). */}
          <BarreOnglets
            conversations={openConversationIds.flatMap((convId) => {
              const conv = sessions.find((s) => s.id === convId);
              if (!conv) return [];
              return [{ id: convId, titre: conv.title, streaming: runtimes.consulter(convId)?.streaming === true }];
            })}
            fichiers={openFiles.map((f) => ({ chemin: f.path, nom: f.name, modifie: f.dirty }))}
            conversationActive={isConvTab(activeTab) ? convIdOfTab(activeTab) : null}
            fichierActif={isConvTab(activeTab) ? null : activeTab}
            onActiverConversation={selectSession}
            onActiverFichier={applyActiveTab}
            onNouvelleConversation={() => handleNewSession()}
            onFermerConversation={closeConversationTab}
            onFermerFichier={closeFileTab}
            onFermerLotConversations={closeConversationTabs}
            onFermerLotFichiers={closeFileTabs}
            onAvis={setOpenFilesNotice}
          />

          <BandeauxOnglets
            avis={openFilesNotice}
            videe={clearedNotice}
            onAnnulerVidage={undoClearConversation}
            onMasquerVidage={() => setClearedNotice(false)}
            debord={debordNotice}
            debordInstant={debordNoticeAt}
            reveil={reveilNotice}
          />

          <div className="agent-tabs__body">
            {isConvTab(activeTab) ? (
              <div className="agent-conversation">
                <div className="chat-log" ref={scrollRef} {...scrollProps}>
                  {turns.length === 0 && (
                    <p className="empty-hint">
                      {cwd
                        ? "Aucun message. Décrivez la tâche à réaliser dans ce projet."
                        : "Choisissez d'abord un projet ci-dessus."}
                    </p>
                  )}
                  <AgentTranscript
                    turns={turns}
                    onFileRef={stableFileRef}
                    cwd={cwd}
                    onReleaseBackground={stableReleaseBackground}
                    onAnnulerChangementModele={stableAnnulerChangementModele}
                    onAnnulerCompaction={queuedPrompts.includes(COMMANDE_COMPACT) ? stableAnnulerCompaction : undefined}
                  />
                </div>

                <div
                  className={`chat-composer${composerDragOver ? " chat-composer--dragover" : ""}`}
                  onDragOver={(e) => {
                    if (streaming || !attachmentsSupported) return;
                    e.preventDefault();
                    setComposerDragOver(true);
                  }}
                  onDragLeave={() => setComposerDragOver(false)}
                  onDrop={(e) => {
                    if (streaming || !attachmentsSupported) return;
                    e.preventDefault();
                    setComposerDragOver(false);
                    const files = filesFromDrop(e);
                    if (files.length > 0) addFiles(files);
                  }}
                >
                  {slashMenu.open && slashMatches.length > 0 && (
                    <ul className="slash-menu" role="listbox">
                      {slashMatches.map((cmd, index) => (
                        <li
                          key={cmd.name}
                          role="option"
                          aria-selected={index === slashMenu.selected}
                          className={`slash-menu__item${index === slashMenu.selected ? " slash-menu__item--selected" : ""}`}
                          onMouseDown={(e) => {
                            // `onMouseDown` (pas `onClick`) : évite que le textarea perde le
                            // focus avant l'insertion, ce qui décalerait le repositionnement du curseur.
                            e.preventDefault();
                            applySlashCommand(cmd);
                          }}
                        >
                          <span className="slash-menu__name">/{cmd.name}</span>
                          {cmd.description && <span className="slash-menu__description">{cmd.description}</span>}
                          {cmd.argumentHint && <span className="slash-menu__hint">{cmd.argumentHint}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {queuedPrompts.map((prompt, index) => (
                    <div
                      key={`${index}-${prompt}`}
                      className="composer-queued"
                      title="Envoyé automatiquement à la fin du tour en cours, dans l'ordre de la file"
                    >
                      <span className="composer-queued__label">
                        {queuedPrompts.length > 1 ? `En file ${index + 1}/${queuedPrompts.length} :` : "En file :"}
                      </span>
                      <span className="composer-queued__text">{prompt}</span>
                      <button
                        type="button"
                        className="composer-queued__cancel"
                        onClick={() => removeQueuedPrompt(index)}
                        aria-label="Retirer ce message de la file"
                        title="Retirer de la file"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                  {/* T-120 — l'état armé seulement : rien quand rien n'est armé. */}
                  <ReveilBanniere reveils={activeReveils} />
                  <AttachmentTray items={attachments} onRemove={removeAttachment} />
                  {attachmentsError && (
                    <div className="result-line result-line--error">
                      {attachmentsError}
                      <button
                        type="button"
                        className="btn btn--ghost result-line__dismiss"
                        onClick={() => setAttachmentsError(null)}
                        aria-label="Masquer l'erreur"
                      >
                        ×
                      </button>
                    </div>
                  )}
                  {/* Erreur micro, progression de transcription, état du mode
                      conversation et messages discrets — voir VoiceControls.tsx. */}
                  <VoiceStatus voice={voice} />
                  <div className="chat-composer__row">
                    {/* Semi-non-contrôlé (defaultValue + ref) : la frappe
                        n'impose plus un re-rendu de page par caractère — voir
                        useComposerLiveDraft.ts, qui pousse aussi les écritures
                        programmatiques (dictée, insertion « / », vidage…)
                        vers le DOM. */}
                    <textarea
                      ref={textareaRef}
                      rows={5}
                      defaultValue={draft}
                      onChange={(e) => {
                        const value = e.currentTarget.value;
                        onComposerChange(value);
                        updateSlashMenu(value, e.currentTarget.selectionStart ?? value.length);
                      }}
                      onKeyDown={handleKeyDown}
                      onPaste={(e) => {
                        // Moteur neutre : les pièces jointes ne passent pas par
                        // `neutral.start` — on le DIT au lieu d'ignorer le collage
                        // en silence (l'utilisateur croyait la fonction absente).
                        if (!attachmentsSupported) {
                          if (clipboardHasImage(e)) {
                            e.preventDefault();
                            setAttachmentsError(
                              "Image collée ignorée : les pièces jointes ne sont disponibles qu'avec le moteur Claude (abonnement).",
                            );
                          }
                          return;
                        }
                        const files = filesFromClipboard(e);
                        if (files.length > 0) {
                          e.preventDefault();
                          addFiles(files);
                          return;
                        }
                        // Repli natif : sous WebKitGTK (Tauri Linux), une
                        // capture d'écran n'apparaît PAS dans `clipboardData`.
                        // On ne tente ce repli que si le presse-papier ne porte
                        // pas de texte (sinon c'est un collage de texte normal,
                        // et interroger l'image ferait clignoter une vignette
                        // pour rien).
                        if (e.clipboardData.getData("text/plain")) return;
                        // Vignette « en chargement » AFFICHÉE TOUT DE SUITE, puis
                        // remplie quand l'image arrive du presse-papier natif
                        // (mécanisme + mesure T-048 : voir Attachments.tsx).
                        collerImageDuPressePapierNatif(beginImage, resolveImage);
                      }}
                      disabled={!cwd}
                      placeholder={
                        streaming && canInject
                          ? "L'agent travaille… (Entrée envoie dans le tour en cours, pris en compte au prochain outil)"
                          : streaming
                            ? "L'agent travaille… (Entrée met votre message en file, envoyé à la fin du tour)"
                            : "Décrivez une tâche pour l'agent… (Entrée pour envoyer, Maj+Entrée pour un saut de ligne)"
                      }
                    />
                    <ChatComposerEnvoi
                      streaming={streaming}
                      brouillonVide={brouillonVide}
                      nbPiecesJointes={attachments.length}
                      piecesEnChargement={attachmentsPending}
                      destinationPrete={Boolean(cwd)}
                      titreEnvoiStreaming={
                        canInject
                          ? "Glisser la demande dans le tour en cours (prise en compte au prochain outil)"
                          : "Mettre en file : envoyé automatiquement à la fin du tour en cours"
                      }
                      onEnvoyer={envoyerDepuisComposeur}
                      onAllerEnBas={descendreEnBas}
                    />
                  </div>
                </div>
              </div>
            ) : (
              activeFile && (
                <div className="file-editor">
                  <div className="file-editor__toolbar">
                    <span className="file-editor__path" title={activeFile.path}>
                      {activeFile.path}
                      {activeFile.truncated && " — fichier tronqué"}
                    </span>
                    <div className="file-editor__toolbar-actions">
                      <button
                        type="button"
                        className="btn btn--ghost"
                        onClick={() => handleReloadFile(activeFile.path)}
                        title="Recharger"
                        aria-label="Recharger le fichier"
                      >
                        ↻
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost"
                        onClick={() => void handleSaveFile(activeFile.path)}
                        disabled={activeFile.kind !== "text" || activeFile.truncated || activeFile.saving || !activeFile.dirty}
                        title="Enregistrer (Ctrl+S)"
                        aria-label="Enregistrer le fichier"
                      >
                        💾
                      </button>
                    </div>
                  </div>
                  {activeFile.truncated && activeFile.kind === "text" && (
                    <div className="file-editor__banner">Fichier tronqué (aperçu 2 Mo) — édition désactivée.</div>
                  )}
                  {activeFile.saveError && (
                    <div className="file-editor__banner file-editor__banner--error">
                      Erreur d'enregistrement : {activeFile.saveError}
                    </div>
                  )}
                  <div className="file-editor__content">
                    <FileEditorView file={activeFile} onChangeContent={handleFileContentChange} />
                  </div>
                </div>
              )
            )}
          </div>
        </div>

        <PanneauLateral cote="droit">
          <SessionsSection
            sessions={sessions}
            sortedSessions={sortedSessions}
            activeSessionId={activeSessionId}
            tabbableSessionId={tabbableSessionId}
            streaming={streaming}
            providers={providers}
            editingSessionId={editingSessionId}
            editingSessionTitle={editingSessionTitle}
            setEditingSessionTitle={setEditingSessionTitle}
            commitEditSessionTitle={commitEditSessionTitle}
            cancelEditSessionTitle={cancelEditSessionTitle}
            startEditSessionTitle={startEditSessionTitle}
            confirmDeleteSessionId={confirmDeleteSessionId}
            setConfirmDeleteSessionId={setConfirmDeleteSessionId}
            deleteSession={deleteSession}
            selectSession={selectSession}
            handleNewSession={handleNewSession}
            sessionsRoving={sessionsRoving}
            archives={archivage.archives}
            restoreArchive={restoreArchive}
            trashArchive={archivage.retirerUneArchive}
            texteDe={(s) => texteRecherchable(sessionAvecToursVifs(s).turns)}
            rattrapage={{ n: nATitrer, etat: rattrapageTitres.etat, lancer: lancerRattrapageTitres, arreter: rattrapageTitres.arreter }}
          />

          <EnAttenteSection lignes={demandes.lignes} onOuvrir={(item) => void demandes.ouvrir(item)} />

          <LlmSection
            selectedAgentKey={selectedAgentKey}
            projectAgentsByScope={projectAgentsByScope}
            handleAgentSelectChange={handleAgentSelectChange}
            selectedAgent={selectedAgent}
            clearAgentSelection={clearAgentSelection}
            streaming={streaming}
            engineProviderId={engineProviderId} comptes={comptes} compteClaude={compteClaude}
            providers={providers}
            handleEngineChange={handleEngineChange}
            permissionMode={permissionMode}
            setPermissionMode={setPermissionMode}
            model={model}
            setModel={setModel}
            effort={effort}
            setEffort={setEffort}
            neutralModelsState={neutralModelsState}
            neutralModels={neutralModels}
            neutralFeaturedIds={neutralFeaturedIds}
            basculerFavoriNeutre={basculerFavoriNeutre}
            neutralModelsError={neutralModelsError}
            vif={{ sessionId, turns }}
            isCompactViewport={isCompactViewport}
          />

          <ConnaissancesSection
            injectedKnowledge={injectedKnowledge}
            knowledgeMode={knowledgeMode}
            changeKnowledgeMode={changeKnowledgeMode}
            selectedProjectId={selectedProjectId}
            streaming={streaming}
            knowledgeIdx={knowledgeIdx}
            cwd={cwd}
            indexingKnowledge={indexingKnowledge}
            knowledgeIndexProgress={knowledgeIndexProgress}
            knowledgeIndexError={knowledgeIndexError}
            handleIndexKnowledge={handleIndexKnowledge}
            pinnedKnowledge={pinnedKnowledge}
            autoKnowledgeDocs={autoKnowledgeDocs}
            claudeMdPath={projectBadges.claudeMdPath}
            claudeMemoryFiles={claudeMemoryFiles}
            handleOpenFile={handleOpenFile}
            unpinKnowledge={unpinKnowledge}
            pinKnowledge={pinKnowledge}
          />

          <McpSection cwd={cwd} usage={mcpUsage} reloadToken={mcpReloadToken} />
          <VeilleurSection cwd={cwd} />
        </PanneauLateral>
      </div>

      {demandes.courante && (
        <PermissionModal
          item={demandes.courante.item}
          extraCount={demandes.courante.autres}
          replie={demandes.courante.replie}
          onMettreDeCote={demandes.mettreDeCote}
          onDecide={(decision, message, rememberTool) =>
            void demandes.decider(decision, message, rememberTool)
          }
        />
      )}
    </div>
  );
});
