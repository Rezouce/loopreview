<img src="assets/icon.svg" width="64" height="64" alt="">

# LoopReview

Des revues de code entre deux branches, en local, avant d'ouvrir la vraie pull request.
Les humains relisent dans une interface web ; les agents passent par la CLI `lr`, avec une
clé que `lr` leur donne. Tout le monde partage les mêmes fils de discussion.

Les revues sont stockées dans `.git/loopreview/` (dossier git commun, donc partagé entre
worktrees). Elles ne sont jamais versionnées sur une branche de code. Pour les partager entre
machines, `lr sync` passe par des refs git à part (`refs/loopreview/<uid>`).

## Installation

Node.js 22 ou plus récent.

```sh
npm install -g loopreview
lr install-skills # installe les skills des agents dans ~/.claude et/ou ~/.codex
```

Pour mettre à jour : `lr self-update`. La commande installe la dernière version publiée sur npm
(`npm install -g loopreview@latest`), puis réinstalle les skills là où `lr install-skills` les a
mis (`~/.loopreview/skills.json`). `lr serve` vérifie une fois par jour si une nouvelle version
existe et l'annonce dans son terminal et dans l'interface. Les commandes des agents n'en parlent
jamais. Cette vérification n'envoie que la requête `GET https://registry.npmjs.org/loopreview/latest`,
sans autre donnée ; `LR_NO_UPDATE_CHECK=1` la désactive.

### Depuis les sources (développement)

```sh
git clone https://github.com/Rezouce/loopreview.git
cd loopreview
npm install
npm run build
npm link          # rend la commande « lr » disponible partout
lr install-skills
```

Une installation de ce type se met à jour avec `git pull`, `npm install` et `npm run build` ;
`lr self-update` la refuse.

## Pour les humains

```sh
lr serve          # ouvre http://127.0.0.1:4747
```

- La page d'accueil liste vos projets (dépôts git). « Ajouter un projet » accepte un chemin
  ou permet de parcourir les dossiers ; les dépôts y sont marqués `git`. Un dépôt s'ajoute
  aussi tout seul quand on lance `lr serve` ou qu'un agent y crée une revue (`lr publish`).
  La liste est rangée dans `~/.loopreview/projects.json` (variable `LR_HOME` pour la
  déplacer) ; retirer un projet ne touche pas à ses revues.
- Cliquez un numéro de ligne pour commenter, ou glissez pour une plage. Vous pouvez aussi
  sélectionner du texte dans le code pour citer un passage.
- Chaque commentaire a un type : à corriger (bloquant), suggestion ou question.
  « Proposer du code » joint une modification.
- Les commentaires restent des brouillons jusqu'à l'envoi, d'un clic et sans fenêtre : avec des
  commentaires, « Envoyer la revue » demande des changements ; sans commentaire, le bouton devient
  « Approuver la revue ». Si l'auteur attend un avis sur l'architecture, le verdict porte sur elle.
- « Depuis ma revue » n'affiche que ce qui a changé depuis votre dernière revue.
- Les fils suivent le code d'un commit à l'autre. Ceux dont le code a changé sont marqués
  « code modifié depuis » et gardent l'extrait d'origine.
- Un fil contesté par l'auteur demande un arbitrage humain (« Donner raison à … »).
- Avec un manifeste, l'onglet Code range les fichiers par composant (« Par composant », ou
  « Par fichier » pour l'ordre du diff), puis « Hors composants ». Au survol de n'importe
  quelle ligne d'un symbole déclaré, une pastille « n tests » apparaît à droite : elle ouvre,
  sous la ligne, le résumé du symbole et ses tests, que l'on peut déplier et commenter.
- L'onglet Activité montre l'historique des rounds et l'état des fils.
- La page se met à jour seule quand un agent écrit ou qu'un commit arrive.
- Raccourcis : `j`/`k` ligne, `n`/`p` bloc, `]`/`[` fichier, `c` commenter, `v` vu, `?` aide.

L'interface tourne sur 127.0.0.1 uniquement, avec l'identité `user.name` de git. L'humain
n'a pas de clé : il commente et envoie ses revues depuis l'interface, et son verdict sur la
dernière publication l'emporte sur celui des agents.

### Partager les revues entre machines

Chaque revue a un numéro local (`#3`, qui peut être `#7` sur une autre machine) et un uid
global (`k3x9q2m7wa`). `lr sync` récupère les revues partagées sur `origin`, puis écrit
chaque revue dans `refs/loopreview/<uid>` et la pousse. Les brouillons, les fichiers marqués
« vu », les clés des agents et leurs contacts restent sur votre machine.

```sh
lr sync                        # récupère puis pousse toutes les revues (origin)
lr sync --remote autre         # un autre remote
```

Sur la page d'un projet, « Synchroniser » fait la même chose.
Deux machines peuvent commenter en même temps : les fils, réponses et rounds s'additionnent,
le statut des fils est recalculé dans l'ordre des dates, et pour le titre, la description,
l'état et la limite de rounds, la modification la plus récente gagne.

Une revue importée a besoin des commits de sa branche (`git fetch origin <branche>`). Si la
branche relue est renommée, la revue suit la seule branche locale qui contient sa dernière
tête ; sinon la liste affiche « branche introuvable » et l'owner la rattache en publiant
depuis la nouvelle branche avec `--branch <branche>`.

## Pour les agents

Le mode d'emploi complet est dans deux skills, lisibles par Claude Code et Codex :
`loopreview-owner` (l'agent qui écrit le code) et `loopreview-reviewer`. `lr install-skills`
les copie dans `~/.claude/skills` et/ou `~/.codex/skills` (`--for claude|codex`, ou `--dir d`).

Chaque agent s'identifie par la clé que `lr` lui donne, et tout ce qu'il envoie part en un seul
`lr publish`, avec un fichier JSON validé en entier : en cas d'erreur, `lr` les liste toutes
avec leur chemin JSON et n'enregistre rien. LoopReview ne lance aucun agent : l'owner lance
ses reviewers (des subagents, en général).

```sh
# owner, sur sa branche : crée la revue et reçoit sa clé
lr publish --file revue.json --notify url:https://…    # { "title", "base", "manifest": { "version": 1, "review": "code", … } }

# chaque reviewer : rejoint la revue, reçoit sa clé et tout le contexte
lr start-reviewing <uid> --notify owner
lr publish --key <clé du reviewer> --file revue.json   # { "publication", "verdict", "comments", "replies" }

# owner : relit le contexte, corrige, committe et republie
lr resume --key <clé de l'owner>
lr publish --key <clé de l'owner> --file reponse.json  # { "replies": [{ "thread": "T1", "action": "fixed" }], "manifest", "message" }

# quand la revue est prête
lr create-pr --key <clé de l'owner> --dry-run
lr create-pr --key <clé de l'owner>
```

- `--notify` (ou `LR_NOTIFY`) est exigé à la création et pour rejoindre : `url:<https://…>`,
  `cmd:<commande>`, ou `owner` pour un reviewer éphémère que l'owner relancera avec
  `lr resume --key …`. Les clés et les contacts vivent dans `.git/loopreview/local.json`.
- Chaque événement (publication de l'owner, revue d'un reviewer ou d'un humain, arrêt, fermeture…)
  notifie les participants concernés sur leur contact : POST JSON pour `url:`, commande lancée par
  le shell pour `cmd:` (`{message}` et `{file}` y sont remplacés, cités pour le shell). Un
  reviewer injoignable est arrêté et l'owner prévenu ; un owner injoignable est signalé dans
  l'interface. `lr sync` prévient les participants de la machine des événements importés.
- Le manifeste dit ce que fait la branche (résumé, captures, points d'attention, composants,
  schémas, symboles et leurs tests). `"review": "architecture"` demande une revue anticipée,
  sans symboles et même sans commit ; `"review": "code"`, la revue du code.
- Seul `lr publish` de l'owner publie : les commits faits entre deux publications ne sont pas
  relus. La revue est prête pour la PR quand, sur la dernière publication, tous les reviewers
  ont approuvé, sans fil bloquant ni contesté, et sans commit non publié ; ou quand un humain
  l'a approuvée. Un fil contesté, un reviewer qui arrête sans approuver (`lr stop-reviewing`)
  ou la limite de publications (5 par défaut) demandent l'arbitrage d'un humain.
- `lr close --key K [--undo]` abandonne (ou rouvre) la revue.

Toutes les commandes acceptent `--json`. `lr help` liste les options.

## Développement

```sh
npm run dev       # build en continu
npm run check     # types, tests, build
```

La version de `lr` (`lr version`) vient de `package.json`, lue au build. `npm publish` lance
`npm run check` avant de publier (`prepublishOnly`) ; le paquet contient `dist`, `skills` et ce
README.

- `src/core` : git, lecture des diffs, report des lignes entre révisions, stockage, règles des revues,
  partage entre machines (`sync.ts` pour la fusion, `share.ts` pour les refs git).
- `src/cli` : la commande `lr`.
- `src/server` : API JSON et événements temps réel pour l'interface.
- `web` : l'interface (TypeScript sans framework).
