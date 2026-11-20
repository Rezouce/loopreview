export const USAGE = `lr : revues de code locales entre deux branches, pour humains et agents.

Usage : lr <commande> [options]

Interface web
  serve [--port 4747] [--no-open] [--as nom]   Lance l'interface sur http://127.0.0.1:<port>

Revues
  open [--base main] [--head branche] [--title t] [--description d | --description-file f] [--max-rounds 5]
                                               (accepte une branche sans commit, pour une revue d'architecture)
  list [--all]                                 Revues ouvertes (--all : aussi les fermées)
  show [id]                                    État, manifeste, architecture, rounds, ce qui attend votre réponse
  describe [id] --file manifeste.json          Envoie le manifeste (résumé, médias, composants, schémas, symboles)
  describe [id] --show                         Affiche le manifeste courant en JSON, à modifier et renvoyer
  diff [id] [--since-review] [--stat]          Diff de la révision courante (ou depuis votre dernière revue)
  close [id] [--undo]                          Ferme (ou rouvre) une revue
  link [id] <branche>                          Rattache la revue à une autre branche locale
  pr [id] [--dry-run] [--force]                Crée la pull request GitHub (gh) une fois la revue approuvée

Commentaires (brouillons jusqu'à « lr submit »)
  comment [id] <chemin>:<ligne>[-<fin>] --body "…" [--kind fix|suggest|question|nit|praise]
          [--suggestion "code" | --suggestion-file f] [--old] [--quote "extrait"]
          [--revision <n>]   (lignes de la révision n, par défaut la dernière)
  comment [id] @summary|@attention:<i>|@media:<id>|@component:<id>|@node:<schéma>/<nœud> --body "…" [--kind …]
                                               Fil sur un bloc du manifeste courant
  reply [id] T<n> --body "…" [--fixed [--commit sha]] [--dispute]
  resolve [id] T<n> [--body "…"]
  reopen [id] T<n> --body "…"
  submit [id] [--verdict comment|approve|changes] [--body "…"] [--scope architecture]
                                               --scope architecture : demande (auteur) ou rend (relecteur)
                                               une revue d'architecture

Partage entre machines (refs/loopreview/<uid>)
  push [id | --all] [--remote origin] [--no-remote]   Écrit le snapshot de la revue et le pousse
  pull [--remote origin]                       Importe ou met à jour les revues partagées
                                               git config loopreview.autopush true : lr submit pousse

Boucle entre agents
  threads [id] [--status open,fixed,disputed,resolved]   Fils, positions dans la révision courante
  feedback [id] [--round <n>] [--all]          Revues reçues que vous n'avez pas encore traitées (Markdown)
  wait [id] [--for any|round|revision] [--timeout 1800]  Attend la revue suivante ou un nouveau commit
  guide                                        Mode d'emploi détaillé pour les agents

Options communes
  --as <nom>      Votre identité (ou variable LR_AS). Sans elle : user.name de git, considéré humain.
  --human         Marque --as comme humain (par défaut, --as désigne un agent).
  --json          Sortie JSON pour les scripts et les agents.
  --body -        Lit le texte sur l'entrée standard.

Sans [id], la commande vise la revue ouverte sur la branche courante. [id] est le numéro local
(#3), l'uid de la revue ou un préfixe d'uid d'au moins 4 caractères.
`;

export const GUIDE = `# LoopReview : mode d'emploi pour les agents

LoopReview stocke des revues de code entre deux branches dans le dépôt git local
(dossier .git/loopreview, jamais sur une branche de code). Les humains utilisent l'interface
web (lr serve), les agents la CLI. Tout le monde voit les mêmes fils de discussion.

Une revue se lit à trois niveaux : la vue d'ensemble (ce que fait la PR, captures, points
d'attention), l'architecture (composants, schémas) et le code. L'agent auteur fournit les
deux premiers dans un manifeste JSON (\`lr describe\`).

## Identité

Passez toujours votre nom : \`--as claude\` ou \`export LR_AS=claude\`. L'auteur de la revue
est celui qui l'a ouverte. Les numéros de fils s'écrivent T<n> (T12).

Les numéros sont locaux : la même revue peut être #3 ici et #7 sur une autre machine, et ses
fils T2 et T5. L'uid de la revue (\`uid\` dans \`lr show --json\`, 10 caractères) est le même
partout : passez-le, ou un préfixe d'au moins 4 caractères, à la place du numéro quand vous
parlez d'une revue partagée.

## Vocabulaire

- Révision : état de la branche relue. Chaque nouveau commit crée une révision.
- Round : une revue envoyée avec \`lr submit\`. Commentaires et réponses restent des brouillons
  invisibles des autres jusque-là.
- Manifeste : la description de la PR par son auteur (résumé, médias, composants, schémas,
  symboles et leurs tests). Chaque \`lr describe\` en ajoute une version.
- Types (--kind) : fix (à corriger, bloquant), suggest, question, nit, praise.
- Statuts de fil : open, fixed (corrigé selon l'auteur, à vérifier), disputed (désaccord : un
  humain arbitre), resolved.

## Agent auteur (écrit le code)

    lr open --base main --title "Export CSV" --description "…" --as codex
    lr describe --file manifeste.json --as codex # décrit la PR (voir « Le manifeste »)
    lr wait --for round --as codex --json        # bloque jusqu'à la revue suivante
    lr feedback --as codex                       # la revue reçue, en Markdown
    # corrigez, committez, puis pour chaque fil :
    lr reply T3 --fixed --body "Échappement ajouté" --as codex
    lr reply T5 --dispute --body "Requis par Excel" --as codex
    lr reply T7 --body "Réponse à la question" --as codex
    lr submit --as codex                         # publie vos réponses
    # recommencez lr wait jusqu'à l'approbation

## Agent relecteur

    lr show 3 --as claude
    lr describe 3 --show --as claude             # le manifeste de l'auteur, s'il y en a un
    lr diff 3 --as claude                        # premier passage : tout le diff
    lr comment 3 src/export/csv.ts:42 --kind fix --body "Champs non échappés" --as claude
    lr comment 3 src/export/csv.ts:40-44 --kind suggest --suggestion-file fix.ts --body "…" --as claude
    lr comment 3 @component:export --kind question --body "Pourquoi pas dans le module existant ?" --as claude
    lr submit 3 --verdict changes --as claude    # ou approve, ou comment
    lr wait 3 --for round --as claude --json     # attend la réponse de l'auteur
    lr diff 3 --since-review --as claude         # seulement ce qui a changé depuis votre revue
    lr threads 3 --status fixed --as claude --json
    lr resolve 3 T3 --as claude                  # le correctif convient
    lr reopen 3 T4 --body "Toujours cassé avec \\"\\n\\"" --as claude
    lr submit 3 --verdict approve --as claude

## Le manifeste (agent auteur)

Le manifeste dit aux relecteurs ce que fait la PR et comment la lire. LoopReview vérifie son
format, pas son contenu : ce sont les relecteurs qui le jugent et le commentent. Produisez :

- toujours un \`summary\` : ce que fait la PR du point de vue de l'utilisateur, en quelques
  lignes de Markdown ;
- des médias dès qu'il y a de l'UI : une capture avant et après de chaque écran touché, une
  vidéo quand il y a une transition ou un parcours ;
- les composants et au moins un schéma dès que la PR dépasse quelques fichiers ;
- un symbole par fonction, méthode ou classe ajoutée ou modifiée, avec ses tests et une
  explication par test ;
- des points d'attention honnêtes : ce dont vous n'êtes pas sûr, ce qui est risqué, ce qui
  casse une API ou un format ;
- un nouveau \`lr describe\` quand le code change de façon notable. L'ancien reste affiché, avec
  le nombre de commits arrivés depuis.

    lr describe --file manifeste.json --as codex   # valide, copie les médias, enregistre une version
    lr describe --show --as codex > manifeste.json # le manifeste courant, à modifier puis renvoyer

Exemple complet :

    {
      "version": 1,
      "summary": "Les lecteurs peuvent commenter un article. Les commentaires s'affichent sous l'article, du plus récent au plus ancien.",
      "attention": [
        { "level": "risk", "text": "La migration supprime la colonne legacy_id.", "refs": ["comments", "db/migrations/0042.sql"] },
        { "level": "unsure", "text": "Pas de pagination : à surveiller au-delà de 500 commentaires.", "refs": ["src/comments/service.ts#CommentService.list"] }
      ],
      "media": [
        { "id": "article-page", "title": "Page d'un article", "caption": "La liste des commentaires sous l'article.",
          "before": "shots/article-before.png", "after": "shots/article-after.png" },
        { "id": "post-comment", "title": "Publier un commentaire", "after": "shots/post-comment.webm" }
      ],
      "components": [
        { "id": "comments", "name": "Commentaires", "status": "added",
          "description": "Modèle, service et routes des commentaires.",
          "files": ["src/comments/**", "src/models/comment.ts", "db/migrations/0042.sql"], "dependsOn": ["articles", "users"] },
        { "id": "articles", "name": "Page d'article", "status": "modified",
          "description": "Affiche la liste et le formulaire.", "files": ["src/articles/*.tsx"] }
      ],
      "diagrams": [
        { "id": "domain", "title": "Modèle de données",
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

Règles :

- Seul \`version\` (1) est obligatoire : un manifeste avec seulement \`summary\` est valide.
- \`attention[]\` : \`level\` vaut \`risk\` (risqué), \`unsure\` (pas sûr) ou \`breaking\` (casse une
  API ou un format) ; \`text\` est requis ; \`refs\` liste des composants, des fichiers ou des
  \`chemin#Symbole\`.
- \`media[]\` : \`id\` et \`title\` requis, \`before\` et/ou \`after\`. Chemins relatifs au fichier du
  manifeste ; types png, jpg, jpeg, gif, webp, mp4, webm (pas de svg). Avertissement au-delà
  de 10 Mo, refus au-delà de 100 Mo. \`lr describe\` copie les fichiers et remplace les chemins
  par des identifiants de média ; renvoyer ces identifiants (après \`--show\`) les conserve.
- \`components[]\` : \`id\`, \`name\` et \`status\` (\`added\`, \`modified\`, \`removed\`) requis. L'ordre
  est l'ordre de lecture : les dépendances d'abord (modèle, puis service, puis UI). \`files\`
  contient des motifs glob relatifs à la racine du dépôt (\`*\` et \`?\` dans un dossier, \`**\` à
  travers les dossiers) ; un fichier qui correspond à plusieurs composants va dans le premier.
  \`dependsOn\` cite d'autres composants ou des noms libres.
- \`diagrams[]\` : \`id\`, \`title\` et \`nodes\` requis. \`nodes[].status\` vaut \`added\`, \`modified\`,
  \`removed\` ou \`unchanged\` ; \`nodes[].component\` doit exister dans \`components\`. \`edges[]\`
  relie deux nœuds du même schéma ; \`status\` vaut \`unchanged\` par défaut.
- \`symbols[]\` : \`path\`, \`name\` et \`line\` requis. Les lignes sont celles de la tête de la
  branche au moment du \`lr describe\` (côté nouveau) ; \`endLine\` vaut \`line\` par défaut. Même
  chose pour \`tests[]\`. Pas de symbole supprimé. LoopReview reporte ces lignes après les
  commits suivants.
- Les identifiants sont uniques dans chaque liste, sans espace ni « / ».

En cas d'erreur, \`lr describe\` les liste toutes, avec leur chemin JSON (\`components[2].files\`),
et n'enregistre rien.

Dans l'onglet Code de l'interface, les fichiers sont groupés par composant, dans l'ordre du
manifeste ; ceux qui ne correspondent à aucun motif vont dans « Hors composants ». Un fichier
de test dont toutes les lignes modifiées sont dans des tests déclarés n'y apparaît pas : les
relecteurs le lisent depuis la pastille « n tests » de chaque symbole. Les imports, l'ouverture
d'un \`describe(\` et les accolades fermantes hors des tests sont tolérés. Un test ajouté ou modifié
mais non déclaré, ou du code de préparation modifié (\`beforeEach\`, helpers, fixtures), envoie son
fichier dans « Hors composants » : déclarez chaque test touché, avec une plage qui couvre tout son code.

## Commenter le manifeste

Un fil peut viser un bloc du manifeste au lieu de lignes de code, avec les mêmes options
(sauf --old, --suggestion et --quote) :

    lr comment 3 @summary --kind question --body "…" --as claude
    lr comment 3 @attention:0 --body "…" --as claude          # indice dans attention, à partir de 0
    lr comment 3 @media:article-page --kind nit --body "…" --as claude
    lr comment 3 @component:comments --kind fix --body "…" --as claude
    lr comment 3 @node:domain/Comment --body "…" --as claude  # <schéma>/<nœud>

\`lr feedback\` range ces fils sous « Vue d'ensemble » et « Architecture », avant les fichiers.
Un fil dont la cible a disparu du manifeste courant est marqué « absent du manifeste courant ».

## Revue d'architecture anticipée

L'auteur peut faire valider l'architecture avant d'écrire le code, puis continuer à coder.

    # auteur
    lr open --base main --title "Commentaires" --as codex   # accepté même sans commit
    lr describe --file manifeste.json --as codex             # composants et schémas
    lr submit --scope architecture --as codex                # demande la revue d'architecture
    lr wait --for round --as codex --json                    # ou continuez à coder en attendant

    # relecteur
    lr show 3 --as claude                                    # « Revue d'architecture : demandée »
    lr describe 3 --show --as claude
    lr comment 3 @component:comments --kind fix --body "…" --as claude
    lr submit 3 --scope architecture --verdict changes --as claude   # ou approve

L'auteur répond aux fils, renvoie un manifeste corrigé et redemande avec
\`lr submit --scope architecture\`. \`summary.architecture\` dans \`lr show --json\` donne l'état
(\`none\`, \`requested\`, \`approved\`, \`changes\`) et les relecteurs concernés. Une approbation
d'architecture ne vaut pas approbation du code (\`readyForPr\`), et les rounds d'architecture ne
comptent pas dans la limite de rounds.

## Règles de la boucle

- Envoyez une seule revue par passage, avec tous vos commentaires (lr submit).
- Ne résolvez pas un fil contesté : c'est à un humain d'arbitrer. \`lr show\` affiche alors
  « arbitrage humain nécessaire ».
- La revue a un nombre maximum de rounds (5 par défaut, --max-rounds). Au-delà sans
  approbation, arrêtez-vous et laissez la main à un humain.
- Les lignes sont celles de la révision courante (\`lr threads\` les recalcule après chaque commit).
  Si un commit arrive entre votre \`lr diff\` et vos \`lr comment\`, passez \`--revision <n>\`
  (le numéro affiché par \`lr diff --json\`) : le fil s'ancre sur le code que vous avez lu.
  Un fil « outdated » porte sur du code qui a changé depuis.
- La revue est prête pour la PR quand un relecteur a approuvé la dernière révision, sans fil
  bloquant ni contesté (\`readyForPr\` dans \`lr show --json\`). \`lr pr\` crée alors la PR GitHub ;
  son corps reprend le résumé et les points d'attention du manifeste.

## Partage entre machines

Les revues voyagent par git, dans \`refs/loopreview/<uid>\`, jamais sur une branche de code.
Seul ce qui est publié part : vos brouillons, les fichiers vus et \`lr wait\` restent locaux.

    lr push                            # écrit le snapshot de la revue et le pousse sur origin
    lr push --all                      # toutes les revues ; --remote <nom>, --no-remote
    lr pull                            # importe les revues des autres, met à jour les vôtres
    lr link 3 feat/csv-v2              # rattache la revue à une branche renommée

- Poussez après chaque \`lr submit\` pour que l'autre machine voie votre revue, ou activez
  \`git config loopreview.autopush true\` : \`lr submit\` pousse alors tout seul (un échec
  affiche un avertissement, l'envoi reste fait).
- Faites \`lr pull\` avant \`lr wait\` ou \`lr feedback\` si l'autre agent travaille ailleurs.
- Si deux machines ont écrit en même temps, \`lr push\` fusionne avant de pousser : rien ne
  se perd. Le statut d'un fil suit ses actions dans l'ordre des dates.
- Une revue importée a besoin des commits de sa branche : \`git fetch origin <branche>\`.
  Sans eux, \`lr show\` le signale et la vue répond 409.

## Codes de sortie

0 succès · 1 erreur · 2 usage incorrect · 124 délai de lr wait dépassé.
`;
