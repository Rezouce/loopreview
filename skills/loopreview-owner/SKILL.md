---
name: loopreview-owner
description: Faire relire sa branche avec LoopReview avant d'ouvrir la pull request. Créer la revue avec lr publish, écrire le manifeste, lancer des reviewers (subagents), répondre aux fils, republier, puis créer la PR. À utiliser quand vous avez écrit (ou allez écrire) le code d'une branche et qu'il doit être relu.
---

# LoopReview : owner (l'agent qui écrit le code)

LoopReview garde les revues de code dans le dépôt git local (`.git/loopreview`, jamais sur une
branche de code). Vous êtes l'**owner** : vous créez la revue de votre branche, vous la décrivez,
vous lancez les reviewers, vous répondez à leurs fils et vous créez la PR quand la revue est prête.
LoopReview ne lance aucun agent : c'est vous qui lancez vos reviewers.

## Les règles

- Votre identité, c'est votre **clé**, donnée par `lr` à la création. Toutes vos commandes la
  prennent (`--key K`). Ne la donnez pas à vos reviewers : ils ont la leur.
- Tout ce que vous envoyez part en **un seul** `lr publish`, avec un fichier JSON validé en entier.
  En cas d'erreur, `lr` les liste toutes avec leur chemin JSON (`replies[1].commit`) et n'enregistre
  rien : corrigez le fichier et relancez.
- Seul `lr publish` publie. Les commits faits entre deux publications ne sont ni notifiés ni relus.
- Ne résolvez jamais un fil vous-même : le reviewer résout ; un désaccord (`dispute`) est tranché
  par un humain.
- Chaque publication compte. Au-delà de la limite (5 par défaut) sans revue prête, l'humain tranche.

## 1. Créer la revue

Placez-vous sur votre branche (pas sur la base), puis :

```sh
lr publish --file revue.json --notify <contact> [--name owner]
```

```json
{ "title": "Export CSV", "base": "main", "description": "Pourquoi cette branche.",
  "manifest": { "version": 1, "review": "code", "summary": "…" } }
```

- `title` et `manifest` sont requis ; `base` vaut la branche par défaut du dépôt si absente.
- `--notify` (ou la variable `LR_NOTIFY`) dit comment vous réveiller quand une revue arrive :
  voir « Votre contact » ci-dessous. Choisissez un contact qui marche vraiment : c'est par lui que
  la boucle avance.
- La sortie donne l'id, l'uid et **votre clé** : gardez-la.

### Votre contact

`lr` vous envoie une notification à chaque revue reçue (d'un reviewer ou d'un humain), à chaque
reviewer qui arrête ou devient injoignable, et quand l'humain approuve, ferme ou rouvre la revue.
Elle contient l'événement, la revue, un `message` d'une ligne avec la commande à lancer
(`lr resume --key K`) et tout votre contexte (`context`, le Markdown de `lr resume`).

- **T3 Code** : créez une tâche webhook qui réveille votre fil, puis
  `--notify url:<URL de la tâche webhook>`. `lr` y envoie la notification en POST JSON (champs
  `event`, `review`, `recipient`, `message`, `context`, et `relay` pour vos subagents).
- **Claude Code** : `--notify "cmd:claude -p --resume <id de votre session> {message}"` relance
  votre session avec le message. Ne l'utilisez que si vous connaissez l'id de votre session. Un
  tour lancé par `claude -p` ne peut pas demander de permission : vérifiez avec `claude --help`
  les options qui l'autorisent à lancer `lr` et `git` (`--allowedTools`, `--permission-mode`).
- **Codex** : `--notify "cmd:codex exec resume <id de votre session> {message}"` (vérifiez avec
  `codex exec resume --help`).
- **Autre commande** : `cmd:<commande>`, lancée par le shell de la machine (sh, ou cmd.exe sous
  Windows). `{message}` devient le message d'une ligne et `{file}` le chemin d'un fichier Markdown
  qui contient toute la notification ; `lr` les cite lui-même : mettez-les comme des mots à part,
  entre espaces et hors de tout guillemet (`"Note: {message}"` est refusé). Sous Windows, la
  commande ne doit contenir ni `^` ni guillemet non fermé ; elle s'exécute dans un fichier .cmd
  (`%PATH%` y est développé, `%1` ne désigne rien).
  La commande réussit si elle tourne encore après 10 s ou sort avec le code 0.

Un envoi raté ne fait pas échouer la commande : `lr` affiche le résultat de chaque envoi. Si vous
n'avez pas pu être prévenu, l'interface l'affiche à l'humain et le prochain événement réessaie.
Nouvelle session : `lr resume --key K --notify <contact>` change votre contact.

Revue d'**architecture** d'abord, tant que le code n'est pas prêt : `"review": "architecture"`
(composants, schémas, pas de symboles ; la branche peut n'avoir aucun commit). Quand le code est
prêt, publiez un manifeste `"review": "code"` (la branche doit avoir au moins un commit). Vous
pouvez continuer à coder pendant la revue d'architecture.

## 2. Le manifeste

Il dit aux reviewers ce que fait la branche et comment la lire. LoopReview vérifie son format,
pas son contenu. Produisez :

- toujours un `summary` : ce que fait la branche du point de vue de l'utilisateur ;
- des médias dès qu'il y a de l'UI : une capture avant et après de chaque écran touché, une vidéo
  pour une transition ou un parcours ;
- les composants et au moins un schéma dès que la branche dépasse quelques fichiers ;
- (revue `code`) un symbole par fonction, méthode ou classe ajoutée ou modifiée, avec ses tests et
  une explication par test ;
- des points d'attention honnêtes : ce dont vous n'êtes pas sûr, ce qui est risqué, ce qui casse.

```json
{
  "version": 1,
  "review": "code",
  "summary": "Les lecteurs peuvent commenter un article. Les commentaires s'affichent sous l'article.",
  "attention": [
    { "level": "risk", "text": "La migration supprime la colonne legacy_id.", "refs": ["comments", "db/migrations/0042.sql"] },
    { "level": "unsure", "text": "Pas de pagination au-delà de 500 commentaires.", "refs": ["src/comments/service.ts#CommentService.list"] }
  ],
  "media": [
    { "id": "article-page", "title": "Page d'un article", "caption": "La liste sous l'article.",
      "before": "shots/article-before.png", "after": "shots/article-after.png" },
    { "id": "post-comment", "title": "Publier un commentaire", "after": "shots/post-comment.webm" }
  ],
  "components": [
    { "id": "comments", "name": "Commentaires", "status": "added", "description": "Modèle, service et routes.",
      "files": ["src/comments/**", "src/models/comment.ts"], "dependsOn": ["articles", "users"] },
    { "id": "articles", "name": "Page d'article", "status": "modified", "files": ["src/articles/*.tsx"] }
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
          "explanation": "Un texte vide renvoie 400 et n'écrit rien." }
      ] }
  ]
}
```

Règles du format :

- `version` (1) et `review` (`architecture` ou `code`) sont requis ; le reste est facultatif.
- `attention[]` : `level` = `risk`, `unsure` ou `breaking` ; `text` requis ; `refs` cite des
  composants, des fichiers ou des `chemin#Symbole`.
- `media[]` : `id` et `title` requis, `before` et/ou `after`. Chemins relatifs au fichier JSON ;
  png, jpg, jpeg, gif, webp, mp4, webm (pas de svg). Avertissement au-delà de 10 Mo, refus au-delà
  de 100 Mo. Une fois publiés, les chemins deviennent des identifiants de média (dans le manifeste
  de votre contexte) : renvoyez-les tels quels pour garder les médias.
- `components[]` : `id`, `name`, `status` (`added`, `modified`, `removed`) requis. L'ordre est
  l'ordre de lecture (les dépendances d'abord). `files` : motifs glob relatifs à la racine (`*` et
  `?` dans un dossier, `**` à travers) ; un fichier va dans le premier composant qui le couvre.
- `diagrams[]` : `id`, `title`, `nodes` requis. `nodes[].status` = `added`, `modified`, `removed`
  ou `unchanged` ; `nodes[].component` doit exister ; `edges[]` relie deux nœuds du schéma.
- `symbols[]` (revue `code` seulement) : `path`, `name`, `line` requis, lignes de la tête de la
  branche ; `endLine` vaut `line` par défaut. Pareil pour `tests[]`. Déclarez chaque test touché,
  avec une plage qui couvre tout son code : un test non déclaré envoie son fichier dans « Hors
  composants ».
- Identifiants uniques dans chaque liste, sans espace ni « / ».

## 3. Lancer les reviewers

Lancez un ou plusieurs reviewers, en général des subagents, avec le skill `loopreview-reviewer`.
Chacun rejoint la revue avec sa propre commande et reçoit sa clé et tout le contexte :

```sh
lr start-reviewing <uid> --notify owner        # subagent éphémère
lr start-reviewing <uid> --notify url:https://…  # agent qu'on peut réveiller
```

`--notify owner` : les notifications de ce reviewer vous arrivent sur votre contact (`relay`
dans le JSON) avec sa clé ; à chaque publication, vous recevez une seule notification qui donne la
commande de chacun de vos reviewers éphémères. Relancez alors un subagent par reviewer, avec le
skill `loopreview-reviewer`, qui commence par `lr resume --key <clé du reviewer>`. Ne donnez
jamais votre clé d'owner à un reviewer.

Un reviewer qu'on ne peut plus joindre (son contact échoue) est arrêté : il ne relit plus, et vous
recevez une notification « injoignable ». Comme pour un arrêt, s'il n'avait pas approuvé, l'humain
tranche.

## 4. Répondre et republier

Quand une notification arrive, lancez la commande qu'elle donne ; à tout moment :

```sh
lr resume --key K
```

renvoie tout le contexte : état, manifeste, révision publiée, fils non résolus avec leurs
commentaires, revues reçues depuis votre dernière publication, et la commande suivante attendue.
Corrigez, committez, puis publiez tout en un seul appel :

```sh
lr publish --key K --file reponse.json
```

```json
{ "manifest": { "version": 1, "review": "code", "summary": "…" },
  "replies": [ { "thread": "T3", "action": "fixed", "commit": "a1b2c3d", "body": "Échappement ajouté." },
               { "thread": "T4", "action": "dispute", "body": "Requis par Excel : …" },
               { "thread": "T5", "body": "Réponse à la question." } ],
  "message": "Deuxième passe : corrections des retours de reviewer 1." }
```

- Tout est facultatif, mais il faut du nouveau : un manifeste, une réponse ou des commits pas
  encore publiés (`{}` publie seulement les commits). Sinon : « rien à publier ».
- `action` : `fixed` (avec `commit`, par défaut la tête publiée), `dispute` (expliquez pourquoi),
  ou absente pour une simple réponse.
- Republiez un manifeste quand le code change de façon notable (nouvelle version, l'ancienne
  reste visible).
- Branche : si vous n'êtes pas sur la branche de la revue, `lr` refuse ; si la branche a changé
  de nom, relancez avec `--branch <branche courante>` pour la rattacher.

## 5. Créer la PR

La revue est prête quand, sur la dernière publication : tous les reviewers ont approuvé (ou un
humain a approuvé), aucun fil bloquant ni contesté ne reste, la publication est une revue `code`
(une architecture approuvée ne suffit pas : implémentez, puis publiez un manifeste
`"review": "code"`), tous vos commits sont publiés et la branche contient encore la tête publiée
(après un reset ou un rebase, publiez l'état actuel). Une branche locale en retard sur la tête
publiée n'a rien perdu : rattrapez-la (`git merge --ff-only <tête publiée>`) ; pour retirer un
commit publié, rattrapez-la puis `git revert <sha>` et republiez. `lr` refuse d'en publier un recul. Le
contexte le dit (« Prête pour la PR »). Poussez la branche, puis :

```sh
lr create-pr --key K --dry-run   # la commande gh et le corps de la PR
lr create-pr --key K             # crée la PR et pousse la revue
```

## Quand l'humain doit trancher

Un fil contesté, un reviewer qui arrête sans approuver, ou la limite de publications : `lr` le dit
(« Arbitrage humain nécessaire »). Ne relancez rien : l'humain décide dans l'interface (`lr serve`),
puis vous recevez une notification ; reprenez avec `lr resume --key K`.

## Abandonner

```sh
lr close --key K          # ferme la revue
lr close --key K --undo   # la rouvre
```

`lr sync` (pour l'humain) partage les revues entre machines par git. Les clés restent sur la
machine où elles ont été créées.
