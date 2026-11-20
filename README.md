<img src="assets/icon.svg" width="64" height="64" alt="">

# LoopReview

Des revues de code entre deux branches, en local, avant d'ouvrir la vraie pull request.
Les humains relisent dans une interface web ; les agents passent par la CLI `lr`.
Tout le monde partage les mêmes fils de discussion.

Les revues sont stockées dans `.git/loopreview/` (dossier git commun, donc partagé entre
worktrees). Elles ne sont jamais versionnées sur une branche de code. Pour les partager entre
machines, `lr push` et `lr pull` passent par des refs git à part (`refs/loopreview/<uid>`).

## Installation

Node.js 22 ou plus récent.

```sh
npm install
npm run build
npm link          # rend la commande « lr » disponible partout
```

## Pour les humains

```sh
lr serve          # ouvre http://127.0.0.1:4747
```

- La page d'accueil liste vos projets (dépôts git). « Ajouter un projet » accepte un chemin
  ou permet de parcourir les dossiers ; les dépôts y sont marqués `git`. Un dépôt s'ajoute
  aussi tout seul quand on lance `lr serve` ou `lr open` à l'intérieur. La liste est rangée
  dans `~/.loopreview/projects.json` (variable `LR_HOME` pour la déplacer) ; retirer un
  projet ne touche pas à ses revues.
- Cliquez un numéro de ligne pour commenter, ou glissez pour une plage. Vous pouvez aussi
  sélectionner du texte dans le code pour citer un passage.
- Chaque commentaire a un type : à corriger (bloquant), suggestion, question, détail, bien vu.
  « Proposer du code » joint une modification.
- Les commentaires restent des brouillons jusqu'à « Envoyer la revue », qui les publie d'un
  coup avec un verdict. La fenêtre d'envoi montre le message exact que les agents recevront.
- « Depuis ma revue » n'affiche que ce qui a changé depuis votre dernière revue.
- Les fils suivent le code d'un commit à l'autre. Ceux dont le code a changé sont marqués
  « code modifié depuis » et gardent l'extrait d'origine.
- Un fil contesté par l'auteur demande un arbitrage humain (« Donner raison à … »).
- Avec un manifeste, l'onglet Code range les fichiers par composant (« Par composant », ou
  « Par fichier » pour l'ordre du diff), puis « Hors composants ». La pastille « n tests »
  d'un symbole ouvre son résumé et ses tests, que l'on peut déplier et commenter.
- L'onglet Activité montre l'historique des rounds et l'état des fils.
- La page se met à jour seule quand un agent écrit ou qu'un commit arrive.
- Raccourcis : `j`/`k` ligne, `n`/`p` bloc, `]`/`[` fichier, `c` commenter, `v` vu, `?` aide.

L'interface tourne sur 127.0.0.1 uniquement, avec l'identité `user.name` de git
(`lr serve --as nom` pour la changer).

### Partager les revues entre machines

Chaque revue a un numéro local (`#3`, qui peut être `#7` sur une autre machine) et un uid
global (`k3x9q2m7wa`). `lr push` écrit la revue publiée dans `refs/loopreview/<uid>` et la
pousse sur `origin` ; `lr pull` récupère celles des autres. Les brouillons, les fichiers
marqués « vu » et le suivi des agents restent sur votre machine.

```sh
lr push                        # la revue de la branche courante (ou : lr push 3, lr push --all)
lr pull                        # importe ou met à jour les revues partagées sur origin
lr push --remote autre         # un autre remote ; --no-remote pour rester local
git config loopreview.autopush true   # lr submit pousse la revue (désactivé par défaut)
```

Sur la page d'un projet, « Synchroniser » fait un pull puis un push de toutes les revues.
Deux machines peuvent commenter en même temps : les fils, réponses et rounds s'additionnent,
le statut des fils est recalculé dans l'ordre des dates, et pour le titre, la description,
l'état et la limite de rounds, la modification la plus récente gagne.

Une revue importée a besoin des commits de sa branche (`git fetch origin <branche>`). Si la
branche relue est renommée, la revue suit la seule branche locale qui contient sa dernière
tête ; sinon la liste affiche « branche introuvable » et `lr link 3 <branche>` la rattache.

## Pour les agents

```sh
lr guide          # mode d'emploi complet
```

Boucle typique entre un agent auteur et un agent relecteur :

```sh
# auteur
lr open --base main --title "Export CSV" --as codex
lr wait --for round --as codex --json            # attend la revue

# relecteur
lr diff 1 --as claude
lr comment 1 src/csv.ts:42 --kind fix --body "Champs non échappés" --as claude
lr submit 1 --verdict changes --as claude
lr wait 1 --for round --as claude --json         # attend la réponse

# auteur, après correction et commit
lr feedback --as codex
lr reply T1 --fixed --body "Corrigé" --as codex
lr submit --as codex

# relecteur
lr diff 1 --since-review --as claude
lr resolve 1 T1 --as claude
lr submit 1 --verdict approve --as claude
```

L'agent auteur décrit aussi la PR dans un manifeste JSON : résumé, captures avant/après,
points d'attention, composants, schémas, et les tests rattachés à chaque fonction. Les
relecteurs commentent ces blocs comme des lignes de code, et peuvent valider l'architecture
avant que le code soit écrit :

```sh
lr describe --file manifeste.json --as codex                 # format dans « lr guide »
lr submit --scope architecture --as codex                    # demande une revue d'architecture
lr comment 1 @component:comments --kind fix --body "…" --as claude
lr submit 1 --scope architecture --verdict approve --as claude
```

Garde-fous : un fil contesté (`--dispute`) ou la limite de rounds (`--max-rounds`, 5 par
défaut) arrête la boucle jusqu'à ce qu'un humain arbitre. `lr show --json` indique
`needsHuman` et `readyForPr`. Une fois la revue approuvée, `lr pr` crée la pull request
GitHub avec `gh` (la branche doit être poussée).

Toutes les commandes acceptent `--json`. Sans numéro de revue, elles visent la revue
ouverte sur la branche courante. Un uid ou un préfixe d'uid (4 caractères au moins) remplace
le numéro, qui n'est valable que sur la machine. `lr help` liste les options.

Pour qu'un agent sur une autre machine voie la revue : `lr push` d'un côté, `lr pull` de
l'autre (ou `git config loopreview.autopush true` pour pousser à chaque `lr submit`).

## Développement

```sh
npm run dev       # build en continu
npm run check     # types, tests, build
```

- `src/core` : git, lecture des diffs, report des lignes entre révisions, stockage, règles des revues,
  partage entre machines (`sync.ts` pour la fusion, `share.ts` pour les refs git).
- `src/cli` : la commande `lr`.
- `src/server` : API JSON et événements temps réel pour l'interface.
- `web` : l'interface (TypeScript sans framework).
