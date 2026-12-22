# Spec — Fonds « merveilles » : un chef-d'œuvre derrière chaque conversation

Statut : à implémenter. Ticket [T-237](tickets.md#t-237).

## 1. Le besoin

Une option d'apparence : le fond de l'application montre, derrière chaque
conversation, une des plus belles choses du monde — une merveille (site
naturel, architecture) ou un chef-d'œuvre (peinture, sculpture…). On le note
d'un geste. Le choix des fonds suivants **apprend de ces notes**, à intervalle
régulier, **sans jamais s'enfermer dans les goûts connus** : une large part
reste réservée à la nouveauté, même quand elle plaît moins.

Décisions de l'utilisateur (2026-12-06) :

| Question | Décision |
|---|---|
| Quand le fond change-t-il ? | À chaque conversation |
| Lien vers le détail de l'œuvre | Oui, quand il existe |
| Source des images | Wikimedia Commons / Wikidata pour commencer |
| Lisibilité | Fond **voilé** (pas de flou) |
| Système de note | Étoiles (1 à 5) |

## 2. Ce que voit l'utilisateur

- **Réglage** (page Configuration, section « Apparence ») : interrupteur
  « Fonds merveilles » (désactivé par défaut), intensité du voile, part de
  découverte (§5.3).
- **Le fond** : l'image couvre toute la fenêtre (`object-fit: cover`), fixe,
  sous les surfaces existantes, qui sont déjà translucides (voir le commentaire
  « Translucidité des surfaces » dans `App.css`). Un voile de la couleur
  `--bg-0` est posé dessus, à 78 % d'opacité par défaut (réglable de 60 à
  90 %). Aucun `backdrop-filter` sur les grandes surfaces : l'utilisateur a
  déjà refusé le flou global.
- **Le cartouche** : discret, dans un coin bas, il devient plus net au survol.
  Il affiche :
  - le titre, l'auteur ou le lieu, la date ;
  - le crédit et la licence de la photo (obligatoires pour les photos
    CC-BY-SA, cas courant pour les sites) ;
  - le lien **« Voir la fiche »** : l'article Wikipédia français s'il existe,
    sinon l'anglais, sinon la page Wikidata. Il s'ouvre dans le navigateur du
    système (le filet de `liensExternes.ts` le prend déjà en charge) ;
  - **cinq étoiles** cliquables. Un nouveau clic change la note. Ne pas noter
    ne compte pas comme un signal, ni positif ni négatif.

## 3. « À chaque conversation »

Chaque conversation reçoit son fond **à sa création**. L'identifiant de
l'œuvre est enregistré dans le document de la conversation (champ `fond`).
Changer d'onglet remet donc le fond de cet onglet : l'image appartient à la
conversation, pas à l'horloge. Une conversation antérieure à l'option reçoit
un fond à son premier affichage. Le comportement est le même pour Chat et
Agent.

## 4. Le catalogue

Le catalogue est construit par des requêtes SPARQL sur Wikidata, puis
rafraîchi chaque semaine (§5.4). Il contient trois familles d'objets :

| Famille | Critère Wikidata (indicatif) |
|---|---|
| Peintures | `P31 = Q3305213`, image `P18`, notoriété : ≥ 25 articles Wikipédia (*sitelinks*) |
| Sculptures, autres œuvres | `P31 = Q860861` (et voisins), même critère |
| Merveilles | Patrimoine mondial `P1435 = Q9259`, image `P18` ; naturel ou culturel |

Chaque fiche enregistre : `id` (QID), titre FR/EN, créateur, date, lieu, URL
de l'image en vignette (`Special:FilePath/…?width=1920`), crédit et licence
(API `extmetadata` de Commons), lien vers la fiche, et des **étiquettes** :

- `famille` : peinture, sculpture, architecture, site naturel… ;
- `epoque` : le siècle ;
- `region` : le continent ;
- `mouvement` : propriété `P135`, si elle est connue ;
- `createur`.

La notoriété par *sitelinks* sert seulement de seuil d'entrée (« parmi les
plus belles »). Elle n'intervient jamais dans le choix d'un fond.

Le catalogue est gardé en local (état `fonds-catalogue`) : l'application
fonctionne avec le dernier catalogue connu. **V1** : l'image se charge
directement depuis Commons, et l'image de la prochaine conversation est
préchargée. Le cache des images sur disque ne viendra en V2 que si une mesure
le justifie. Une image qui ne charge pas fait revenir le fond normal, avec une
mention dans le cartouche et une entrée au journal. Aucun échec muet.

## 5. Choisir, apprendre, explorer

### 5.1 Le profil de goût

Pour chaque étiquette `t`, le profil retient un score : la moyenne des écarts
à la note neutre, tirée vers zéro tant qu'il y a peu de notes.

```
score(t) = Σ (étoiles − 3) / (n(t) + k)        k = 3
```

Le score prédit d'une œuvre est la moyenne des scores de ses étiquettes.

### 5.2 Le tirage d'un fond

À chaque nouvelle conversation, on tire d'abord le **mode**. La découverte
sort avec la probabilité `p` (§5.3) ; sinon, c'est l'exploitation.

- **Découverte** : parmi les œuvres jamais montrées, on prend celle dont les
  étiquettes ont été **le moins vues**. Les notes sont ignorées. C'est ce
  tirage qui fait revenir les régions, les époques et les familles délaissées.
- **Exploitation** : tirage pondéré (softmax, température 0,5) sur le score
  prédit, parmi les œuvres admissibles.

Ces contraintes valent dans les deux modes :

- **Pas de répétition** : une œuvre montrée ne revient pas avant 200
  conversations. Une œuvre notée 5 étoiles peut revenir au bout de 60 jours.
- **Diversité immédiate** : le nouveau fond ne partage ni la famille ni la
  région des deux fonds précédents.
- **Pas d'exclusion par étiquette** : une étiquette mal notée voit sa
  probabilité baisser, sans jamais tomber à zéro. Seule l'**œuvre** notée
  1 étoile ne revient plus.

### 5.3 La place de la nouveauté est un plancher, pas un résultat

La part de découverte vaut `p = 35 %` par défaut. Elle est réglable de 20 à
60 %, et l'apprentissage **ne la modifie jamais**. C'est voulu : la
nouveauté garde sa place même quand elle est moins bien notée. Une
découverte mal notée renseigne le profil comme une autre, sans réduire la
part suivante.

### 5.4 L'apprentissage périodique

Au démarrage, si le dernier passage date de plus de 7 jours, deux étapes
s'exécutent.

1. **Recalcul du profil** (§5.1), localement et sans coût, à partir de toutes
   les notes.
2. **Rafraîchissement du catalogue** : de nouvelles œuvres sont ajoutées, pour
   moitié **proches** des étiquettes les mieux notées (même mouvement,
   créateur ou région) et pour moitié tirées **au hasard** dans des zones
   encore jamais montrées.

Chaque passage est consigné dans le journal : nombre de notes, cinq meilleures
et cinq pires étiquettes, œuvres ajoutées.

**V2 (hors périmètre)** : un modèle lirait chaque mois ce bilan et
proposerait des œuvres ou des axes de découverte que le profil seul ne
trouverait pas (une curation). Ce sera un ajout facultatif, routé selon la
sobriété ; la V1 n'en dépend pas.

## 6. Données persistées

| État (`stateWrite`) | Contenu |
|---|---|
| `fonds-catalogue` | fiches (§4), date du dernier rafraîchissement |
| `fonds-notes` | `{ id, etoiles, date }[]` ; une note modifiée remplace la précédente |
| `fonds-historique` | `{ id, date, mode }[]`, plafonné à 500 entrées |
| `fonds-profil` | scores par étiquette, date du dernier recalcul |

Les réglages (activé, voile, part de découverte) vont dans la config, à la
clé `apparence.fonds`, via `appConfig.writeConfig`.

## 7. Découpage

- `ui/src/fondsChoix.ts` contient la logique pure : profil, tirage, contraintes.
  Le hasard y est injecté pour être testable.
- `ui/src/fondsCatalogue.ts` regroupe les requêtes Wikidata/Commons et la
  normalisation des fiches.
- `ui/src/FondMerveille.tsx` affiche l'image, le voile et le cartouche avec
  ses étoiles.
- Le réglage s'ajoute dans la page Configuration.

## 8. Critères d'acceptation (tests)

1. Sur 1 000 tirages avec un RNG fixé, la part de découverte vaut `p` à
   ± 3 points, **même quand toutes les découvertes sont notées 1 étoile**.
2. Une étiquette dont toutes les notes valent 1 étoile garde une probabilité
   de tirage non nulle en exploitation.
3. Une œuvre déjà montrée ne revient pas dans la fenêtre de non-répétition.
   Une œuvre notée 1 étoile ne revient jamais.
4. Deux fonds consécutifs n'ont jamais la même famille ni la même région,
   tant que le catalogue le permet.
5. Le fond d'une conversation est stable : rouvrir l'onglet remet la même
   œuvre.
6. Une image qui ne charge pas fait revenir le fond normal et laisse une
   entrée au journal.
7. Le cartouche affiche toujours le crédit et la licence de la photo.

## 9. Complément du 2026-12-06 : un onglet « Apparence » et des couleurs accordées à l'œuvre

### 9.1 Un vrai onglet « Apparence »

La configuration de l'option a d'abord été rendue sous « Modèle par défaut
(Projets) », dans l'onglet Fournisseurs. L'utilisateur ne l'a pas trouvée.
Elle devient un onglet de premier niveau de Configuration, « Apparence », placé
avant « Clavier » dans `CONFIG_TABS` (`ProvidersPage.tsx`). L'onglet contient :

- l'interrupteur « Fonds merveilles » ;
- l'intensité du voile ;
- la part de découverte ;
- la case « Couleurs accordées à l'œuvre » (§9.2).

`ModeleDefautProjets.tsx` revient à son état d'origine.

### 9.2 Couleurs accordées à l'œuvre

Une case à cocher, cochée par défaut quand les fonds sont actifs, adapte la
palette de l'interface à l'œuvre affichée.

**Extraction** : l'image est chargée avec `crossOrigin="anonymous"` et réduite
à environ 64 px sur un canvas. Un k-means ou une médiane de coupe en extrait
5 couleurs dominantes, avec leur poids. La palette est calculée une seule fois
par œuvre et gardée dans un état (`fonds-palettes`, QID → palette). Si Commons
ne renvoie pas d'en-tête CORS (canvas « tainted »), l'œuvre garde le thème
d'origine et une ligne est écrite au journal.

**Variables concernées** (`theme.css`), posées sur `:root` par le service des
fonds puis retirées à la désactivation :

| Variable | Règle |
|---|---|
| `--bg-0`, `--bg-1`, `--bg-2`, `--bg-inset` | Teinte de la couleur dominante. La luminosité et la saturation restent proches de celles des valeurs d'origine : les fonds restent très sombres. |
| `--neon-cyan`, `--neon-magenta`, `--neon-violet` (et leurs `-dim`, `--border-*`, `--glow-*` dérivés) | Les trois couleurs les plus saturées de la palette, ajustées en luminosité jusqu'à un contraste **≥ 4,5:1** sur `--bg-1`. |
| `--border-0`, `--border-1` | Déduites du fond teinté. |
| `--text-0/1/2` | Gardent leur luminosité. Elles ne reçoivent qu'une légère teinte, au plus 10 % de saturation. |
| `--status-*` | **Jamais modifiées** : leur sens (ok, attention, erreur) ne dépend pas de l'œuvre. |

**Œuvre terne** : si la palette n'a pas trois couleurs de saturation ≥ 0,25, les
accents manquants reprennent leur valeur d'origine.

**Transition** : fondu de 600 ms au changement de conversation, et aucun fondu
si `prefers-reduced-motion` est activé.

**Code** : `fondsPalette.ts`, en logique pure (quantification, conversions
HSL, contraste WCAG, correspondance palette → variables), testé sans DOM.
L'extraction par canvas reste une fine couche à côté.

**Critères d'acceptation**

8. Toute palette produite donne des accents de contraste ≥ 4,5:1 sur `--bg-1`,
   et des textes `--text-0` de contraste ≥ 7:1. Le test porte sur au moins une
   palette très claire, une très sombre, une monochrome et une saturée.
9. Les variables `--status-*` ne sont jamais écrites.
10. Décocher la case ou désactiver les fonds retire toutes les variables posées :
    le thème d'origine revient exactement.

### 9.3 Cliquet de taille : relever les plafonds plutôt que les contourner

La première implémentation a collé ses ajouts sur des lignes existantes
(`…; import …`, `return; serviceFonds()…`). Le contrôle passait, mais il était
contourné en silence. C'est refusé. Les ajouts vont sur leurs propres lignes,
et les dérogations de `scripts/cliquet-taille.json` sont relevées du nombre
exact de lignes ajoutées pour `ChatPage.tsx`, `AgentPage.tsx` et
`ProvidersPage.tsx`. Le relèvement est dit dans le compte rendu.

## 10. Complément du 2026-12-15 : des sources d'art, et une part pour chacune (T-252)

Cette section remplace les §4 et §5.2 là où elles diffèrent.

| Source | Contenu | Part |
|---|---|---|
| Art | peintures par mouvement (≥ 3 articles Wikipédia), sculptures | 60 % |
| Art généré par IA | Civitai, thème paysage, tout public, 3 images par auteur au plus | 30 % |
| Lieux | patrimoine mondial | 10 % |

- La source est tirée **avant** l'œuvre. Les notes jouent à l'intérieur d'une source ; elles ne changent pas ces parts.
- Chaque source a sa case dans « Apparence ». Une source coupée ne sort jamais ; la dernière active ne se décoche pas.
- Diversité : un lieu diffère des deux fonds précédents par la famille et la région ; une œuvre, par le créateur et le mouvement.
- Les nouvelles images en hauteur sont écartées.
