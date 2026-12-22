# Étude — pédagogie visuelle dans les réponses

Ouverte le 2026-12-19. **État : proposition, rien n'est tranché.** Seul le lot V0
(images, T-258) est codé, et son rendu reste à vérifier dans l'application.
Version 2 du même jour, réécrite après une relecture adverse qui a invalidé le
premier schéma (une iframe isolée dans la page) par des mesures — voir §2.3.

Question d'origine (2026-12-19, dictée, reformulée) : intégrer dans la réponse le
maximum de pédagogie visuelle, quel que soit le modèle choisi par le routeur ; le
rendu 3D dans le navigateur a beaucoup évolué ; proposer des stratégies solides.

## 1. Ce que « réussi » veut dire

- Une réponse qui explique une structure, un flux, une comparaison, une grandeur ou
  un objet dans l'espace le **montre**, à l'endroit du texte qui en parle.
- Cela vaut **pour tous les moteurs** (Claude, agent neutre, modèle local) : ce
  qu'un petit modèle ne sait pas produire proprement ne lui est pas demandé.
- Un visuel raté ne casse jamais la réponse ni l'application : il retombe sur du
  texte lisible, y compris quand on rouvre la conversation.
- Aucun visuel ne peut atteindre le disque, les secrets, les commandes de
  l'application, ni faire sortir une donnée du poste.
- Tout fonctionne sans Internet (rien depuis un CDN).

## 2. Faits établis

### 2.1 Dans le code (lu le 2026-12-19)

| Fait | Où |
|---|---|
| Tout le texte de l'assistant passe par un seul composant, `react-markdown` + `remark-gfm`, sans HTML brut | `ui/src/Markdown.tsx` |
| En flux, un bloc de code non fermé est **refermé artificiellement** avant le rendu : le composant ne sait donc pas si un bloc est réellement fini | `closeDanglingFence`, `Markdown.tsx` |
| Le dernier bloc en flux est reparsé à chaque rendu | T-113, ouvert |
| La webview n'a aucune CSP | `src-tauri/tauri.conf.json` |
| La page principale peut lire, écrire, supprimer tout fichier, lire le coffre de secrets, lancer un exécutable quelconque et ouvrir un terminal ; aucun filtre par commande | `src-tauri/src/lib.rs` (`fs_write_file`, `secret_get`, `open_external`, `open_terminal`…) |
| Toute navigation vers l'extérieur, **y compris celle d'un sous-cadre**, est renvoyée au navigateur ou au client de mail du système | `src-tauri/src/garde_navigation.rs` |
| Le guide du projet n'est déposé que pour le moteur Claude en projet, et c'est une source à chercher, pas une instruction | `sidecar/src/claude.ts`, `sidecar/src/paletteTour.ts` |
| Le routeur associe une complexité à un moteur et un modèle ; il n'a aucun catalogue de capacités par modèle, et il n'est actif par défaut que sur la page Chat | `sidecar/src/router.ts` |
| L'aperçu HTML par `srcdoc` a déjà été écarté de l'éditeur : il casse CSS, images et liens relatifs | `ui/src/FileEditor.tsx` |

### 2.2 Mesuré sur le poste (2026-12-19, WebKitGTK 2.52.6 du système)

- **WebGL 2 disponible, WebGPU absent** (`navigator.gpu` indéfini).
- Une iframe `sandbox="allow-scripts"` alimentée par `srcdoc`, avec une CSP
  `default-src 'none'` :
  - **partage le fil d'exécution de la page** : 3 s de boucle dans l'iframe
    retardent la page de 3 s ;
  - **peut se naviguer elle-même** (`location.href = …`), et cette navigation
    atteint le garde de navigation, qui l'ouvrirait dans le navigateur du
    système — adresse `http(s)` ou `mailto:` avec corps ;
  - **voit le canal de commandes** (`window.webkit.messageHandlers.ipc`) ; seule
    la clé d'invocation, absente de l'iframe, l'empêche d'appeler une commande ;
  - ses autres chargements (image, feuille de style, formulaire, fenêtre) sont
    bien bloqués.
- `mermaid.min.js` 11.14 pèse 3,2 Mo (0,87 Mo compressé).

Non mesuré : tout le comportement sous Windows (WebView2) ; la version de
WebKitGTK embarquée dans l'AppImage ; le mode de rendu logiciel ; le nombre de
contextes WebGL simultanés tolérés ; la mémoire par cadre.

### 2.3 Ce que ces mesures invalident

Le schéma « iframe isolée dans la page », celui des chats web, **ne tient pas
ici** :

1. un `while(true)` écrit par erreur gèle toute l'application, bouton d'arrêt
   compris, et la gèle de nouveau à chaque réouverture de la conversation ;
2. un visuel peut faire partir une donnée sans clic, par une simple navigation ;
3. le dernier verrou entre le visuel et les commandes de l'application est une
   clé que Tauri écrit en clair sur la sortie d'erreur quand un appel échoue
   (`tauri-2.11.5/src/webview/mod.rs`, ligne 1756).

Un navigateur protège ses pages par un processus par site. La webview Linux ne le
fait pas.

### 2.4 Sources externes (consultées le 2026-12-19)

| Sujet | Fait | Source |
|---|---|---|
| WebGPU, Chromium Windows x64 | activé depuis la version 113 | [suivi gpuweb](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status), édité le 2026-10-02 |
| WebGPU, WebKitGTK | aucune mention dans les notes lues (2.52, 2.55.2) ; ticket ouvert sans activité depuis 2023 | [webkitgtk.org](https://webkitgtk.org/), [bug 257694](https://bugs.webkit.org/show_bug.cgi?id=257694) <!-- audit-publication:ok --> |
| three.js | r187 du 2026-10-30 ; `WebGPURenderer` toujours « experimental », repli automatique sur WebGL 2 | [releases](https://github.com/mrdoob/three.js/releases), [manuel](https://threejs.org/manual/pages/webgpurenderer.html) <!-- audit-publication:ok --> |
| Mermaid | 13.0.0, MIT ; au moins 10 avis de sécurité d'août 2025 à août 2026 (première page de la liste seulement) : un XSS critique, des injections HTML et CSS, **trois boucles infinies** | [avis](https://github.com/mermaid-js/mermaid/security/advisories) |
| KaTeX | 0.19.1, MIT, rendu synchrone, rendu possible côté serveur | [dépôt](https://github.com/KaTeX/KaTeX) |
| MCP Apps | SEP-1865, « Stable (2026-01-26) » : interface HTML renvoyée par un outil, iframe avec `allow-scripts` **et** `allow-same-origin` sur une origine distincte, réseau déclaré par domaine | [spécification](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx) |
| Claude | visuels interactifs dans le fil, construits en HTML, 2026-03-12 (bêta) | [annonce](https://claude.com/blog/claude-builds-visuals), [support](https://support.claude.com/en/articles/13979539-custom-visuals-in-chat-and-cowork) <!-- audit-publication:ok --> |
| ChatGPT | modules interactifs pour plus de 70 notions de maths et sciences, 2026-03-10 ; la page ne dit pas s'ils sont écrits d'avance ou générés | [annonce](https://openai.com/index/new-ways-to-learn-math-and-science-in-chatgpt) <!-- audit-publication:ok --> |
| Gemini | « dynamic view » : le modèle écrit HTML/CSS/JS à la volée, 2025-11-18 | [Google Research](https://research.google/blog/generative-ui-a-rich-custom-visual-interactive-user-experience-for-any-prompt/) <!-- audit-publication:ok --> |

Deux écoles se dessinent donc : **le code libre** écrit par le modèle (Claude,
Gemini) et, peut-être, **le catalogue de modules** (ChatGPT). Aucun des trois ne
publie la façon dont il isole ses visuels.

Non vérifié : Vega-Lite, Observable Plot, D2, Excalidraw (version, poids) ;
Mermaid 13 (structure en paquets séparés, poids) ; le gaussian splatting dans
three.js.

## 3. Stratégie proposée

### 3.1 Le principe : le modèle écrit des données, l'application garde le code

Tout ce qui s'affiche **dans le fil** est rendu par du code de l'application, à
partir de données que le modèle fournit et qui sont validées avant affichage.
Le code écrit par un modèle ne s'exécute **jamais dans la page** : il part dans
une webview séparée, que l'on peut tuer.

Ce principe répond d'un coup aux trois échecs du §2.3, et il sert l'exigence
« tous les moteurs » : remplir un formulaire de données validé par un schéma est
à la portée d'un petit modèle, écrire une page interactive ne l'est pas.

### 3.2 L'échelle visuelle

L'agent prend **le premier niveau qui suffit**.

| Niveau | Forme | Ce que le modèle écrit | Rendu | Dans le fil |
|---|---|---|---|---|
| 0 | Tableau, liste | Markdown | existant | oui |
| 1 | Image : capture, graphique tracé par un script | `![légende](chemin)` | `<img>` | oui (T-258) |
| 2 | Formule | `$$…$$` | KaTeX, code de l'application | oui |
| 3 | **Visuel du catalogue** : courbe à curseurs, graphique, frise, schéma de flux simple, scène 3D prête | bloc `visuel` contenant du JSON | composants de l'application | oui, interactif |
| 4 | Schéma Mermaid | bloc `mermaid` | atelier de rendu → image inerte | oui, figé |
| 5 | Page interactive libre (HTML, three.js libre) | fichier `.html` autonome ou bloc | visionneuse séparée | vignette + bouton |

Le niveau 1 se pousse dès maintenant : un graphique tracé par un script est juste
par construction, puisque le code s'exécute sur les vraies données.

### 3.3 Le catalogue (niveau 3) — le cœur de la proposition

Un bloc ` ```visuel ` contient un objet JSON : un `type` et ses paramètres. Chaque
type est un composant React de l'application, avec un schéma de validation.

Premier jeu proposé, choisi pour ce qui s'explique le mieux en le manipulant :

| Type | Sert à | Interaction |
|---|---|---|
| `courbe` | une ou plusieurs fonctions de paramètres | curseurs sur les paramètres |
| `graphique` | barres, lignes, nuage, à partir de données | survol, séries à masquer |
| `frise` | chronologie, étapes | — |
| `flux` | étapes et flèches, une dizaine de nœuds | — |
| `scene3d` | objet à faire tourner, repère et vecteurs, nuage de points, vue éclatée | rotation, zoom, curseurs |

Les formules d'une `courbe` passent par un évaluateur d'expressions borné
(opérations et fonctions mathématiques, rien d'autre), jamais par `eval`.

Un JSON invalide, un type inconnu ou un bloc resté ouvert s'affichent comme un
bloc de code ordinaire. La validité se teste par script : c'est ce qui rend le
banc du §3.7 possible.

Limite assumée : le catalogue ne montre que ce qu'il contient. Il grandit par
tickets, à partir des demandes que le niveau 5 révélera.

### 3.4 La 3D

- Dans le fil : les scènes `scene3d` du catalogue, three.js livré avec
  l'application, **rendu WebGL 2** (`WebGLRenderer` ; le `WebGPURenderer` est
  encore « experimental »).
- WebGPU : amélioration possible sous Windows plus tard, jamais un prérequis.
- Une seule scène animée à la fois ; hors écran, elle est démontée. Le nombre de
  contextes WebGL que tolère la webview est à mesurer avant de fixer le budget.
- three.js libre : niveau 5 seulement.

### 3.5 L'atelier de rendu et la visionneuse (niveaux 4 et 5)

Une **seconde webview**, distincte de la page principale :

- chargée depuis une origine qui n'est pas celle de l'application, donc sans
  droit sur ses commandes (à prouver, c'est le critère de sortie) ;
- son propre garde de navigation : **toute** navigation refusée, rien n'est
  renvoyé au navigateur du système ;
- aucune ressource distante, bibliothèques livrées avec l'application ;
- un délai maximal : au-delà, la webview est détruite et recréée, et le contenu
  fautif est mémorisé par son empreinte pour ne pas être relancé à la
  réouverture.

Deux usages :

- **atelier, invisible** : il reçoit un schéma Mermaid et rend un SVG sans HTML
  embarqué, affiché dans le fil comme une image inerte. Mermaid (3 Mo) y est
  chargé une fois, pas dans la page principale ;
- **visionneuse, visible** : elle affiche une page interactive libre. Dans le
  fil, une vignette avec titre et bouton « Ouvrir ».

La page libre doit être **autonome** (tout en ligne, aucune ressource à côté ni
sur Internet) ; l'application le vérifie et le dit au lieu d'afficher une page
vide.

Ce que cela coûte : l'interactif libre n'est pas dans le fil, contrairement à
Claude ou Gemini. C'est le prix de l'absence d'isolation par processus sous
Linux. À revoir si une mesure montre qu'une webview fille peut être placée dans
le fil sans problème de défilement.

### 3.6 Pendant le flux et à la relecture

- La fermeture réelle d'un bloc se lit sur le texte brut, **avant**
  `closeDanglingFence`. Un bloc non fermé affiche un cadre d'attente.
- Un tour interrompu laisse un bloc tronqué : il reste du code, jamais exécuté.
- Rendu une fois, mis en cache par empreinte du contenu (voir T-113).
- Dans un long fil, un visuel ne se monte que lorsqu'il entre à l'écran.

### 3.7 Consignes et routeur : ne demander à chaque modèle que ce qu'il sait faire

- Les consignes visuelles partent dans **l'instruction système de chaque tour**,
  pour tous les moteurs, comme l'annonce de `ask_user` — pas dans le guide, que
  seul Claude reçoit et qu'il doit chercher.
- Une **table de capacités visuelles par modèle** est à créer (elle n'existe pas
  dans le routeur) : niveau maximal annoncé à chaque modèle. L'instruction du
  tour se compose à partir d'elle, que le modèle ait été choisi par le routeur
  ou imposé.
- Ce niveau se **mesure** : un banc d'une trentaine de demandes par modèle, jugé
  par script (JSON valide au schéma pour le niveau 3, schéma analysé sans erreur
  pour le niveau 4, image rendue non vide pour le niveau 5).
- Les tours sans écran (tâches planifiées, relais) gardent les niveaux 0 à 4 :
  leur transcription se relit ensuite dans l'application. Le niveau 5 n'y est
  pas annoncé.

### 3.8 Les règles pédagogiques données aux modèles

1. Un visuel quand il fait comprendre plus vite que le texte : structure, flux,
   comparaison, évolution, espace. Jamais pour décorer.
2. Une idée par visuel, placé juste après la phrase qu'il illustre.
3. Toujours une légende, et une phrase qui dit ce qu'il faut y voir.
4. Les données d'un graphique viennent d'un calcul ou d'une source, pas de la
   mémoire du modèle.
5. Interactif seulement si manipuler apprend quelque chose.
6. Le texte reste compréhensible sans le visuel.

Elles reprennent les principes classiques de la conception multimédia
(cohérence, signalement, contiguïté), non revérifiés pour cette étude.

## 4. Lots et critères de sortie

Tailles relatives : S = une séance, M = quelques séances, L = un chantier.

| Lot | Contenu | Taille | Critère de sortie |
|---|---|---|---|
| V0 | Images locales (T-258) | fait | rendu vu dans l'application, Linux et Windows |
| V1 | Consignes dans l'instruction du tour, table de capacités (tous à 1 au départ) | S | un modèle local et Claude insèrent chacun un graphique tracé par script |
| V2 | Formules : KaTeX, `$$…$$` seulement ; détection de fermeture réelle des blocs | S | un prix en dollars reste du texte ; formule tronquée = code ; polices livrées, pas de réseau |
| V3 | Catalogue : `courbe`, `graphique`, `frise`, `flux` ; banc par modèle | M | JSON invalide = code ; taux de validité mesuré par modèle ; la table de capacités en découle |
| V4 | Atelier de rendu + Mermaid | L | **preuve de sécurité** sur Linux et Windows : commandes inaccessibles, navigation refusée, boucle infinie tuée au délai sans geler la page, non relancée à la réouverture ; charges des avis Mermaid rejouées ; relecture adverse |
| V5 | `scene3d` (WebGL 2) | M | mesuré sous WebKitGTK (système et AppImage) et WebView2 ; budget de contextes tenu |
| V6 | Visionneuse de pages libres | M après V4 | mêmes preuves que V4 ; page non autonome signalée ; relecture adverse |

V3 passe avant V4 : il apporte l'interactif dans le fil sans ouvrir de surface
d'attaque, et il vaut pour tous les modèles. V4 est le lot risqué ; s'il échoue
à sa preuve, les niveaux 4 et 5 ne se font pas et le catalogue reste la seule
voie.

## 5. Ce qui n'est pas retenu

- **Iframe isolée dans la page** : invalidée par les mesures du §2.2.
- **HTML brut dans le Markdown** (`rehype-raw`), **Mermaid dans la page** :
  exécution ou gel dans la page principale.
- **Bibliothèques depuis un CDN** : écran vide sur un poste sans sortie Internet.
- **Remplacer le rendu par Streamdown** : lié à Tailwind, et il ne règle pas
  l'isolation.
- **WebGPU comme base** : absent de la webview Linux.
- **MCP Apps maintenant** : la spécification exige une origine distincte avec
  `allow-same-origin` et du réseau par domaine ; c'est une étude à part, qui
  pourra s'appuyer sur la visionneuse.
- **Outil `montrer_visuel`** renvoyant l'erreur de rendu au modèle : ne sert que
  les moteurs à outils ; à rouvrir si le banc montre trop d'échecs.
- **Images produites par un modèle d'image** : illustration, pas explication.

## 6. Constats annexes sur le code actuel

Trouvés pendant l'étude, indépendants d'elle. Aucun n'est exploitable tant
qu'aucun contenu de modèle ne s'exécute dans la page ; ils le deviendraient.

1. La clé d'invocation de Tauri est écrite en clair sur la sortie d'erreur en cas
   d'appel refusé. Le lanceur de bureau redirige cette sortie vers un fichier de
   `/tmp`, lisible par un agent. Chaîne complète non rejouée.
2. Le garde de navigation ne distingue pas le cadre principal d'un sous-cadre.
3. La consigne « montrer une image » ajoutée par T-258 est dans le guide : elle
   n'atteint que le moteur Claude en projet.
4. Une image distante se charge sans clic (noté dans T-258) : cela contredit
   « aucune donnée ne sort du poste ».

## 7. À trancher

1. Le principe du §3.1 : catalogue dans le fil et code libre en visionneuse
   séparée (proposé), ou accepter le risque de gel pour avoir le code libre dans
   le fil.
2. Le premier jeu du catalogue (§3.3) : est-ce le bon, que manque-t-il ?
3. Images distantes : les bloquer, les charger au clic, ou les laisser.
4. Graphiques : composants maison simples (proposé) ou Vega-Lite, à décider
   après mesure de son poids et lecture de ses avis de sécurité.
5. Les constats du §6 deviennent-ils des tickets maintenant ?
