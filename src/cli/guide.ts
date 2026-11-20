export const USAGE = `lr : revues de code locales entre deux branches, pour humains et agents.

Usage : lr <commande> [options]

Interface web
  serve [--port 4747] [--no-open] [--as nom]   Lance l'interface sur http://127.0.0.1:<port>

Revues
  open [--base main] [--head branche] [--title t] [--description d | --description-file f] [--max-rounds 5]
  list [--all]                                 Revues ouvertes (--all : aussi les fermées)
  show [id]                                    État, rounds, fils, ce qui attend une réponse de votre part
  diff [id] [--since-review] [--stat]          Diff de la révision courante (ou depuis votre dernière revue)
  close [id] [--undo]                          Ferme (ou rouvre) une revue
  pr [id] [--dry-run] [--force]                Crée la pull request GitHub (gh) une fois la revue approuvée

Commentaires (brouillons jusqu'à « lr submit »)
  comment [id] <chemin>:<ligne>[-<fin>] --body "…" [--kind fix|suggest|question|nit|praise]
          [--suggestion "code" | --suggestion-file f] [--old] [--quote "extrait"]
          [--revision <n>]   (lignes de la révision n, par défaut la dernière)
  reply [id] T<n> --body "…" [--fixed [--commit sha]] [--dispute]
  resolve [id] T<n> [--body "…"]
  reopen [id] T<n> --body "…"
  submit [id] [--verdict comment|approve|changes] [--body "…"]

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

Sans [id], la commande vise la revue ouverte sur la branche courante.
`;

export const GUIDE = `# LocalReview : mode d'emploi pour les agents

LocalReview stocke des revues de code entre deux branches dans le dépôt git local
(dossier .git/localreview, jamais poussé). Les humains utilisent l'interface web (lr serve),
les agents la CLI. Tout le monde voit les mêmes fils de discussion.

## Identité

Passez toujours votre nom : \`--as claude\` ou \`export LR_AS=claude\`. L'auteur de la revue
est celui qui l'a ouverte. Les numéros de fils s'écrivent T<n> (T12).

## Vocabulaire

- Révision : état de la branche relue. Chaque nouveau commit crée une révision.
- Round : une revue envoyée avec \`lr submit\`. Commentaires et réponses restent des brouillons
  invisibles des autres jusque-là.
- Types (--kind) : fix (à corriger, bloquant), suggest, question, nit, praise.
- Statuts de fil : open, fixed (corrigé selon l'auteur, à vérifier), disputed (désaccord : un
  humain arbitre), resolved.

## Agent auteur (écrit le code)

    lr open --base main --title "Export CSV" --description "…" --as codex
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
    lr diff 3 --as claude                        # premier passage : tout le diff
    lr comment 3 src/export/csv.ts:42 --kind fix --body "Champs non échappés" --as claude
    lr comment 3 src/export/csv.ts:40-44 --kind suggest --suggestion-file fix.ts --body "…" --as claude
    lr submit 3 --verdict changes --as claude    # ou approve, ou comment
    lr wait 3 --for round --as claude --json     # attend la réponse de l'auteur
    lr diff 3 --since-review --as claude         # seulement ce qui a changé depuis votre revue
    lr threads 3 --status fixed --as claude --json
    lr resolve 3 T3 --as claude                  # le correctif convient
    lr reopen 3 T4 --body "Toujours cassé avec \\"\\n\\"" --as claude
    lr submit 3 --verdict approve --as claude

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
  bloquant ni contesté (\`readyForPr\` dans \`lr show --json\`). \`lr pr\` crée alors la PR GitHub.

## Codes de sortie

0 succès · 1 erreur · 2 usage incorrect · 124 délai de lr wait dépassé.
`;
