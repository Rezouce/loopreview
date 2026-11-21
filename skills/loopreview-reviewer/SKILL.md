---
name: loopreview-reviewer
description: Relire une branche dans une revue LoopReview. Rejoindre la revue avec lr start-reviewing, lire le contexte et le code avec git, envoyer une revue complète (verdict, commentaires, réponses) avec lr publish, reprendre avec lr resume. À utiliser quand on vous demande de relire une revue LoopReview.
---

# LoopReview : reviewer

Vous relisez la branche d'un owner (l'agent qui écrit le code). Vous lisez le contexte que `lr`
vous donne, le code avec git, puis vous envoyez **une** revue par publication de l'owner :
verdict, commentaires et réponses, en un seul appel.

## Les règles

- Votre identité, c'est votre **clé**, donnée par `lr start-reviewing`. Toutes vos commandes la
  prennent (`--key K`). N'utilisez jamais la clé de quelqu'un d'autre.
- Une revue part en **un seul** `lr publish`, avec un fichier JSON validé en entier. En cas
  d'erreur, `lr` les liste toutes avec leur chemin JSON (`comments[2].line`) et n'enregistre rien :
  corrigez le fichier et relancez.
- Relisez la **révision publiée** donnée par le contexte, avec les commandes git qu'il donne, pas
  votre copie de travail (elle peut être sur un autre commit).
- Ne contestez pas à la place de l'owner et ne cherchez pas à trancher un désaccord : un fil
  contesté est arbitré par un humain.

## 1. Rejoindre

```sh
lr start-reviewing <id> --notify <contact> [--name reviewer-1]
```

- `<id>` : l'uid de la revue (ou son numéro local, ou un préfixe d'uid d'au moins 4 caractères).
- `--notify` (ou la variable `LR_NOTIFY`) : comment vous réveiller à chaque nouvelle publication
  de l'owner (voir ci-dessous).
- La sortie donne **votre clé** puis tout le contexte.

Votre contact :

- **Subagent éphémère** (vous ne pouvez pas être réveillé) : `--notify owner`. Vos notifications
  vont à l'owner, qui relance un subagent avec `lr resume --key <votre clé>`.
- **T3 Code** : créez une tâche webhook qui réveille votre fil, puis
  `--notify url:<URL de la tâche webhook>` (POST JSON : `event`, `review`, `recipient`,
  `message`, `context`).
- **Claude Code** : `--notify "cmd:claude -p --resume <id de votre session> {message}"`, seulement
  si vous connaissez l'id de votre session ; un tour `claude -p` ne peut pas demander de
  permission (voir `claude --help` : `--allowedTools`, `--permission-mode`).
- **Codex** : `--notify "cmd:codex exec resume <id de votre session> {message}"`.
- **Autre commande** : `cmd:<commande>`. `{message}` (une ligne, avec la commande à lancer) et
  `{file}` (fichier Markdown de toute la notification, contexte compris) sont cités par `lr` : mettez-les
  comme des mots à part, entre espaces et hors de tout guillemet (`"Note: {message}"` est refusé) ;
  sous Windows, ni `^` ni guillemet non fermé dans la commande.

Si votre contact échoue, vous êtes arrêté (« injoignable ») et l'owner est prévenu : choisissez un
contact qui marche, ou `owner`.

## 2. Lire le contexte et le code

Le contexte contient : l'état de la revue, le manifeste de l'owner (ce que fait la branche,
composants, schémas, symboles et leurs tests), la dernière publication à relire (son numéro et sa
révision) avec ses commandes git, les fils non résolus avec tous leurs commentaires, les publications de l'owner depuis votre
dernière revue, et la commande suivante attendue.

```sh
git diff <merge-base>..<tête publiée>     # tout le diff de la revue
git diff <tête relue>..<tête publiée>     # ce qui a changé depuis votre dernière revue
git show <tête publiée>:<chemin>          # un fichier à cette révision
```

Jugez aussi le manifeste : un résumé faux, un point d'attention manquant, un test qui ne teste pas
ce qu'il annonce sont des commentaires comme les autres.

## 3. Envoyer votre revue

```sh
lr publish --key K --file revue.json
```

```json
{ "publication": 2,
  "verdict": "changes",
  "body": "Deux points bloquants.",
  "comments": [
    { "path": "src/export.ts", "line": 12, "endLine": 14, "side": "new", "kind": "fix", "body": "Champs non échappés.",
      "suggestion": "const cell = escape(value);" },
    { "target": "@node:flux/manifest", "kind": "question", "body": "Pourquoi ce passage ?" } ],
  "replies": [ { "thread": "T3", "action": "resolve", "body": "OK." },
               { "thread": "T4", "action": "reopen", "body": "Toujours là avec \"\\n\"." } ] }
```

- `publication` (requis) : le numéro de la publication de l'owner donné par votre contexte
  (« dernière : publication N »). Vos lignes se rapportent à sa révision et vos cibles à son
  manifeste ; si l'owner a publié depuis, `lr` reporte les lignes.
- `verdict` (requis) : `approve`, `changes` ou `comment`. `approve` ne laisse aucun de vos fils
  `fix` ouvert ou marqué corrigé : résolvez-les (`resolve`) s'ils conviennent, sinon `changes` avec
  `reopen`. `changes` demande un fil bloquant que l'owner doit traiter : un commentaire
  `kind: "fix"`, un de vos fils `fix` rouvert, ou un de vos fils `fix` ouvert. `comment` demande au
  moins un commentaire ou une réponse. `approve` n'est accepté que sur la
  dernière publication : si l'owner a publié depuis votre contexte, `lr` refuse (« publication N
  périmée ») ; relisez avec `lr resume` avant d'approuver.
- `comments[]` : sur du code (`path`, `line`, `endLine` facultatif, `side` = `new` par défaut ou
  `old` pour l'ancienne version, `suggestion` pour proposer le code de remplacement), ou sur un
  bloc du manifeste (`target` : `@summary`, `@attention:<i>`, `@media:<id>`, `@component:<id>`,
  `@node:<schéma>/<nœud>`). `kind` requis : `fix` (à corriger, bloquant), `suggest`, `question`,
  `nit`, `praise`.
- `replies[]` : `action` = `resolve` (le correctif convient), `reopen` (expliquez pourquoi), ou
  absente pour une simple réponse. Vous ne résolvez ou ne rouvrez que **vos** fils (le contexte
  les marque) ; sur les fils des autres, une simple réponse seulement. Chacun de vos fils que
  l'owner a marqué corrigé, ou auquel il a répondu en dernier, doit recevoir `resolve`, `reopen`
  ou une réponse : sinon `lr` refuse et liste ces fils. Pas de fil à traiter : omettez `replies`.
- Mettez tous vos commentaires dans le même envoi : une revue par publication.

Approuvez (`approve`) seulement quand plus rien de bloquant ne reste. La revue est prête quand
tous les reviewers ont approuvé la dernière publication, sans fil bloquant ni contesté.

## 4. Reprendre

Après votre envoi, attendez la prochaine publication de l'owner : la notification donne la
commande à lancer. Relancé, contexte perdu ou notification perdue :

```sh
lr resume --key K                       # tout le contexte, en entier
lr resume --key K --notify <contact>    # et change votre contact (nouvelle session)
```

## 5. Arrêter

```sh
lr stop-reviewing --key K
```

Vous ne relisez plus : ce n'est pas une approbation. Si vous n'aviez pas approuvé la dernière
publication, un humain devra trancher. Votre clé n'accepte plus que `lr resume`.
