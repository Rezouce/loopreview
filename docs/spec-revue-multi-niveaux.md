# Spec : revue multi-niveaux et partage des revues

> La CLI décrite ici est remplacée par [spec-cli-agents.md](spec-cli-agents.md). Le manifeste, les fils ciblés, l'interface et le partage restent valables.

Une grosse PR se relit mal fichier par fichier. LoopReview propose trois niveaux de lecture pour une même revue :

1. **Vue d'ensemble** : ce que fait la PR, avec des captures avant/après et des vidéos, et les points d'attention.
2. **Architecture** : les composants touchés, des schémas qui montrent ce qui est ajouté, modifié ou supprimé, et le
   lien entre chaque concept et ses fichiers.
3. **Code** : le diff groupé par composant, dans l'ordre de lecture, avec les tests rattachés à chaque symbole.

Principes :

- L'agent auteur fournit tout le contenu des niveaux 1 et 2 et les liens entre tests et symboles, sous la forme d'un
  manifeste JSON envoyé avec `lr describe`. LoopReview l'affiche. Il valide le format, mais ne vérifie pas que le
  contenu est vrai : ce sont les relecteurs qui le jugent et le commentent.
- Ce qui n'entre dans aucun composant reste visible dans une section « Hors composants » (fichiers supprimés, config,
  tests non rattachés). Ce n'est pas une erreur, juste un endroit où ces changements ne se perdent pas.
- On peut commenter chaque niveau, pas seulement des lignes de code.
- La revue d'architecture peut commencer avant le code.
- Les revues se partagent entre machines par git, dans `refs/loopreview/<uid>`, jamais sur la branche de code.

Hors périmètre pour l'instant : le « vu » par symbole ou par composant.

## Découpage en PR

| PR | Contenu | Base |
|---|---|---|
| #2 | Renommage LocalReview en LoopReview | master |
| A | Manifeste, médias, vue d'ensemble, architecture, fils hors lignes, revue d'architecture anticipée | #2 |
| B | Code groupé par composant, tests par symbole, section « Hors composants » | A |
| C | Identifiants globaux, `lr push` / `lr pull`, lien revue-branche | B |

## 1. Le manifeste

### Format (version 1)

```json
{
  "version": 1,
  "summary": "Markdown court : ce que fait la PR, du point de vue de l'utilisateur.",
  "attention": [
    { "level": "risk", "text": "La migration supprime la colonne legacy_id.", "refs": ["comments", "db/migrations/0042.sql"] }
  ],
  "media": [
    { "id": "article-page", "title": "Page d'un article", "caption": "La liste des commentaires sous l'article.",
      "before": "shots/article-before.png", "after": "shots/article-after.png" },
    { "id": "post-comment", "title": "Publier un commentaire", "after": "shots/post-comment.webm" }
  ],
  "components": [
    { "id": "comments", "name": "Commentaires", "status": "added",
      "description": "Markdown : rôle du composant, choix faits.",
      "files": ["src/comments/**", "src/models/comment.ts"], "dependsOn": ["articles", "users"] }
  ],
  "diagrams": [
    { "id": "domain", "title": "Modèle de données", "description": "Markdown facultatif.",
      "nodes": [
        { "id": "Comment", "label": "Comment", "status": "added", "component": "comments", "note": "texte, auteur, date" },
        { "id": "Article", "label": "Article", "status": "unchanged" }
      ],
      "edges": [ { "from": "Comment", "to": "Article", "label": "appartient à", "status": "added" } ] }
  ],
  "symbols": [
    { "path": "src/comments/service.ts", "name": "CommentService.create", "line": 12, "endLine": 40,
      "summary": "Crée un commentaire après validation.",
      "tests": [
        { "path": "tests/comments.test.ts", "name": "refuse un commentaire vide", "line": 40, "endLine": 52,
          "explanation": "Vérifie qu'un texte vide renvoie une erreur 400 et n'écrit rien." }
      ] }
  ]
}
```

Règles :

- Tous les champs sont facultatifs sauf `version`. Un manifeste avec seulement `summary` est valide.
- `attention[].level` : `risk` (risqué), `unsure` (l'auteur n'est pas sûr), `breaking` (casse une API ou un format).
  `refs` contient des identifiants de composants, des chemins de fichiers ou des `chemin#Symbole`.
- `media[]` : `before` et `after` sont facultatifs, mais l'un des deux est requis. Les chemins sont relatifs au
  fichier du manifeste. Types acceptés : png, jpg, jpeg, gif, webp, mp4, webm (pas de svg, qui peut contenir du
  script). `lr describe` copie les fichiers dans le stockage de la revue et remplace les chemins par des identifiants
  de média (`<12 premiers caractères du sha256>.<ext>`). Avertissement au-delà de 10 Mo, refus au-delà de 100 Mo.
- `components[]` : l'ordre du tableau est l'ordre de lecture (les dépendances d'abord : modèle, puis service, puis
  UI). `status` : `added`, `modified`, `removed`. `files` : motifs glob (`*`, `**`, `?`) relatifs à la racine du
  dépôt. Un fichier qui correspond à plusieurs composants va dans le premier. `dependsOn` référence d'autres
  composants du manifeste ou des noms libres (composants existants non touchés).
- `diagrams[]` : `nodes[].status` vaut `added`, `modified`, `removed` ou `unchanged` ; idem pour `edges[].status`
  (défaut `unchanged`). `nodes[].component` est facultatif et doit exister dans `components`.
- `symbols[]` : `line` et `endLine` sont les lignes du symbole dans la version courante de la branche (côté nouveau).
  `endLine` vaut `line` par défaut. Même chose pour les tests. Un symbole supprimé n'a pas sa place ici.

Validation par `lr describe` (format seulement) : JSON valide, `version` = 1, identifiants uniques dans chaque liste,
références internes existantes (`dependsOn` vers un composant du manifeste n'est pas exigé, `nodes[].component` et
les extrémités des `edges` le sont), lignes dans les bornes du fichier à la tête de branche, médias lisibles et du bon
type. Les erreurs sont listées toutes ensemble, avec leur chemin JSON (`components[2].files`).

### Stockage

- `Review.manifests: ManifestVersion[]`, où `ManifestVersion = { n, revision, at, author, data }`. Chaque
  `lr describe` ajoute une version (on ne modifie jamais une version existante). La dernière est la courante.
- Les médias sont dans `<git-common-dir>/loopreview/media/<review id>/<media id>`.
- Symboles et tests sont ancrés sur la tête de la révision où le manifeste a été envoyé. Pour la révision courante,
  leurs lignes sont recalculées comme celles des fils (`mapRange` dans `linemap.ts`), avec un indicateur `outdated`.
- Un manifeste plus ancien que la révision courante reste affiché, avec un bandeau « Décrit à la révision n,
  k commits depuis ». Chaque composant dont un fichier a changé depuis porte la mention « modifié depuis la
  description ».

### CLI

- `lr describe [id] --file manifeste.json` : valide, copie les médias, enregistre une version. `--json` renvoie la
  version créée. Tout le monde peut décrire, mais en pratique c'est l'auteur.
- `lr describe [id] --show` : affiche le manifeste courant en JSON (médias en identifiants), pour que l'agent le
  modifie et le renvoie.
- `lr show` indique s'il y a un manifeste, sa révision, et l'état de la revue d'architecture.
- `lr pr` : si un manifeste existe, le corps de la PR GitHub reprend `summary` et les points d'attention avant la
  ligne « Relu localement avec LoopReview ».

### Guide des agents

`src/cli/guide.ts` et `docs/agents.md` (gardés identiques) expliquent à l'agent auteur quoi produire et quand :

- toujours un `summary` ;
- des médias dès qu'il y a de l'UI (captures avant/après de chaque écran touché, une vidéo quand il y a une
  transition ou un parcours) ;
- les composants et au moins un schéma dès que la PR dépasse quelques fichiers ;
- un symbole par fonction, méthode ou classe ajoutée ou modifiée, avec ses tests et une explication par test ;
- les points d'attention honnêtes : ce dont il n'est pas sûr ;
- un nouveau `lr describe` quand le code change de façon notable.

Le guide inclut le format du manifeste et un exemple complet.

## 2. Fils hors lignes

- `Thread.target?: ThreadTarget`, avec
  `ThreadTarget = { type: "summary" } | { type: "attention", index } | { type: "media", id } | { type: "component", id } | { type: "node", diagram, id }`.
- Un fil avec `target` n'a pas de lignes : `path = ""`, `start = end = 0`, `sha = ""`, `snippet = []`. Sa position
  vaut `missing: true` si la cible n'existe plus dans le manifeste courant.
- CLI : `lr comment [id] @summary`, `@attention:<index>`, `@media:<id>`, `@component:<id>`,
  `@node:<diagram>/<node>`, avec les mêmes options que pour une ligne (sauf `--old`, `--suggestion`, `--quote`).
- Le message Markdown d'un round (`feedback.ts`) range ces fils sous `## Vue d'ensemble` et `## Architecture`, avant
  les fichiers, avec le titre de la cible au lieu d'un numéro de ligne.
- `lr threads` affiche la cible à la place de `chemin:ligne`.

## 3. Revue d'architecture anticipée

L'agent auteur peut demander une revue de l'architecture avant ou pendant l'implémentation, et continuer à coder.

- `lr open` accepte une branche sans commit par rapport à la base : la révision 1 a un diff vide.
- `Round.scope?: "architecture"`. `lr submit --scope architecture` (auteur) demande la revue d'architecture ; le
  relecteur répond avec `lr submit --scope architecture --verdict approve|changes|comment`.
- `ReviewSummary.architecture = { state: "none" | "requested" | "approved" | "changes", by: string[] }`, calculé à
  partir des rounds `scope = architecture` (dernière demande de l'auteur, puis verdicts des relecteurs après elle).
- Une approbation d'architecture ne compte pas pour `readyForPr`. Les rounds d'architecture ne comptent pas dans
  `maxRounds`.
- `lr wait` et `lr feedback` remettent ces rounds comme les autres ; le message porte « Revue d'architecture » dans
  son en-tête.
- Interface : pas de fenêtre d'envoi. Si une demande est en attente et que l'utilisateur est relecteur, le bouton
  porte sur l'architecture (« Envoyer la revue d'architecture » ou « Approuver l'architecture »).

## 4. Interface

Onglets de la page d'une revue : **Vue d'ensemble** (`#/p/<pid>/r/<id>/overview`), **Architecture**
(`/architecture`), **Code** (`/code`, l'actuel onglet Fichiers), **Activité** (`/activity`). L'adresse sans suffixe
ouvre la vue d'ensemble s'il existe un manifeste, sinon le code. Sans manifeste, les onglets Vue d'ensemble et
Architecture affichent comment en produire un (`lr describe`).

Le code de l'interface est déjà gros (`web/review.ts`). Les nouveaux écrans vont dans leurs propres modules
(`web/overview.ts`, `web/architecture.ts`, `web/diagram.ts`, …). Ils réutilisent les composants et les couleurs
existants (`web/style.css`, `web/ui.ts`) et fonctionnent sur un écran étroit.

### Vue d'ensemble

- Titre, résumé (Markdown via `md()`), bandeau d'ancienneté du manifeste.
- Points d'attention, colorés par niveau. Chaque référence est cliquable : composant vers l'Architecture, fichier ou
  symbole vers le Code.
- Médias : avant et après côte à côte (empilés sur écran étroit), légende, clic pour agrandir. Vidéos avec
  `<video controls>`.
- Sur chaque bloc (résumé, point d'attention, média), un bouton « Commenter » qui crée un fil ciblé. Les fils
  s'affichent sous leur bloc.

### Architecture

- Chaque schéma est dessiné en SVG. Placement automatique avec `@dagrejs/dagre` (version exacte, publiée depuis au
  moins deux semaines), rendu par notre code.
- Trois modes : **Changements** (défaut : l'avant et l'après côte à côte, chacun coloré par statut ; l'un sous
  l'autre sur un écran étroit), **Avant** (sans les ajouts), **Après** (sans les suppressions).
- Un nœud porte un badge avec le nombre de fils ouverts sur lui ou sur son composant.
- Clic sur un nœud : panneau latéral avec le composant (description, fichiers, dépendances), les fils du nœud et du
  composant, et « Commenter ».
- Sous les schémas, la liste des composants dans l'ordre de lecture : statut, description, nombre de fichiers, lien
  « Lire le code » qui ouvre l'onglet Code sur ce composant.

### Code (PR B)

- Deux modes : **Par composant** (défaut quand un manifeste existe) et **Par fichier** (l'affichage actuel).
- Par composant : l'arbre et le diff suivent l'ordre des composants, chaque groupe a un en-tête (nom, statut, lien
  vers l'Architecture). Puis la section **Hors composants** : fichiers qui ne correspondent à aucun motif, et fichiers
  de test dont des lignes modifiées ne sont couvertes par aucun test déclaré. Les fichiers supprimés vont dans leur
  composant s'ils correspondent à un motif, sinon dans Hors composants.
- Un fichier de test dont toutes les lignes modifiées sont dans des tests déclarés n'apparaît pas dans le mode Par
  composant : on le lit depuis ses symboles. Il reste visible dans le mode Par fichier.
- Sur la première ligne de chaque symbole déclaré, une pastille « n tests » (ou « aucun test » si la liste est vide).
  La même pastille apparaît au survol de toute ligne du symbole (le plus petit symbole qui a des tests quand ils
  sont imbriqués) et ouvre le panneau sous cette ligne.
  Un clic ouvre, sous la ligne, le résumé du symbole et la liste de ses tests : nom, explication, emplacement, et le
  code du test dépliable. Ce code est commentable comme n'importe quelle ligne (fil classique sur le fichier de test).
- La navigation clavier existante (`j`/`k`, `n`/`p`, `]`/`[`) suit l'ordre affiché.

## 5. Partage entre machines (PR C)

### Identifiants

- `Review.uid`, `Thread.uid`, `Comment.uid`, `Round.uid`, `ManifestVersion.uid` : chaînes aléatoires de 10 caractères
  base32, créées à l'écriture. Les numéros locaux (`#3`, `T5`) restent, et la CLI accepte aussi un uid ou un préfixe
  d'uid non ambigu pour une revue.
- Les numéros sont locaux : la même revue peut être `#3` ici et `#7` ailleurs. Le guide le dit.

### Snapshot

`lr push` écrit un commit sur `refs/loopreview/<uid>` avec la plomberie git (`hash-object -w`, `mktree`,
`commit-tree`, `update-ref`), sans toucher au working tree ni à l'index :

```
review.json          métadonnées : uid, title, description, base, head, author, state, maxRounds, createdAt, metaAt, revisions[{head, base, at}]
threads/<uid>.json   fil publié, commentaires publiés seulement, références de révision par sha de tête
rounds/<uid>.json    round, avec les uid de fils et de commentaires
manifests/<uid>.json version de manifeste
media/<id>           fichiers des médias
```

Les brouillons ne quittent jamais la machine. `viewed` et `cursors` non plus.

### Fusion

Tout ce qui est publié ne fait que s'ajouter, donc fusionner deux états revient à une union :

- fils, commentaires, rounds, manifestes, médias : union par uid ;
- statut d'un fil : recalculé à partir des actions publiées, dans l'ordre de `at` (départ `open`) ;
- révisions : union par sha de tête, numérotées localement dans l'ordre de `at` ; les références de révision passent
  par le sha au moment de l'import ;
- métadonnées (titre, description, état, maxRounds) : la plus récente selon `metaAt` gagne.

### Commandes

- `lr push [id | --all] [--remote <nom>]` : écrit le snapshot (parent : la valeur actuelle de la ref locale), puis,
  s'il y a un remote (`origin` par défaut, `--no-remote` pour rester local) : `git fetch` de la ref distante ; si
  elle n'est pas un ancêtre de la ref locale, importe son contenu, réécrit un snapshot avec deux parents, puis pousse
  `refs/loopreview/<uid>`.
- `lr pull [--remote <nom>]` : `git fetch <remote> +refs/loopreview/*:refs/loopreview-remotes/<remote>/*`, puis
  importe chaque snapshot (création d'une revue locale si l'uid est inconnu).
- `git config loopreview.autopush true` : `lr submit` lance `lr push` sur la revue. Un échec affiche un avertissement
  sans faire échouer l'envoi. Désactivé par défaut.
- Interface : un bouton « Synchroniser » sur la page d'un projet (pull, puis push de toutes les revues).

### Lien revue-branche

Une branche git n'a pas d'identifiant stable ; les commits en ont un.

- Dans `sync()`, si la branche `r.head` n'existe plus : chercher les branches locales qui contiennent la dernière tête
  connue (`git for-each-ref --contains <sha> refs/heads`). S'il y en a exactement une, mettre `r.head` à jour.
  Sinon, `ReviewSummary.branchMissing = true`.
- `lr link [id] <branche>` refait l'association à la main.
- Si les commits d'une revue importée ne sont pas dans le dépôt, la vue répond 409 avec
  « Les commits de cette revue sont absents : git fetch <remote> <branche> ».

## Tests attendus

- Core : validation du manifeste (cas valides et chaque erreur), glob, regroupement par composant, report des lignes
  des symboles, fils ciblés, scope architecture et `ReviewSummary.architecture`, fusion (idempotence, ordre
  indifférent, statut recalculé), push/pull entre deux clones et un dépôt nu.
- CLI : `lr describe`, `lr comment @…`, `lr submit --scope`, `lr push`/`lr pull`, `lr link`.
- Serveur : vue avec manifeste, service des médias (type MIME, `nosniff`, chemin hors du dossier refusé), création
  d'un fil ciblé.
- `npm run check` passe à chaque PR.
