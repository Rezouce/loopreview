# Spec : une CLI pour les agents, sans ambiguïté

Cette spec remplace la CLI décrite dans `spec-revue-multi-niveaux.md` (commandes `open`, `describe`,
`comment`, `reply`, `submit`, `wait`, `push`, `pull`, `link`, `pr`…). Le format du manifeste, les fils
ciblés, l'interface et le format des snapshots restent ceux de cette spec, sauf mention contraire.

Objectif : le moins d'ambiguïté possible, et une API qui ne laisse pas l'agent se tromper. Chaque
commande a un seul sens, l'identité vient de `lr` et pas d'un nom choisi, et tout ce qu'un agent envoie
part en un seul appel, validé en entier avant d'être enregistré.

LoopReview ne lance aucun agent. C'est l'owner qui lance ses reviewers (des subagents, en général) et
qui décide d'en relancer.

## Découpage en PR

| PR | Contenu |
|---|---|
| A | Participants et clés, `publish`, `start-reviewing`, `resume`, `stop-reviewing`, `close`, `create-pr`, `sync`, règles d'approbation, type de revue dans le manifeste, skills et `install-skills`. Suppression des anciennes commandes. `--notify` est exigé, validé et enregistré. |
| B | Envoi des notifications (url, commande, owner), échecs et reviewer injoignable, notification après une revue envoyée depuis l'interface. |
| C | Interface : participants, bandeaux (commits non publiés, owner injoignable), décision humaine (approuver, relancer les revues), créer la PR, fermer et rouvrir, choisir la branche d'une revue dont la branche a disparu. |
| D | Paquet npm, `self-update`, vérification quotidienne des mises à jour dans `lr serve` et l'interface. |

## 1. Les commandes

| Commande | Qui | Ce qu'elle fait |
|---|---|---|
| `lr publish --file p.json --notify <contact> [--name n]` | owner | Crée la revue de la branche courante et renvoie la clé de l'owner |
| `lr publish --key K --file p.json [--branch b]` | owner, reviewer | Owner : nouveau manifeste et/ou réponses aux fils, publie les commits. Reviewer : commentaires, réponses, verdict |
| `lr start-reviewing <id> --notify <contact> [--name n]` | reviewer | Rejoint la revue, renvoie une clé de reviewer et tout le contexte |
| `lr resume --key K` | owner, reviewer | Renvoie tout le contexte du participant (agent relancé, contexte perdu, notification perdue) |
| `lr stop-reviewing --key K` | reviewer | Le reviewer ne relit plus. Ne compte pas comme une approbation |
| `lr close --key K [--undo]` | owner | Abandonne la revue, ou la rouvre |
| `lr create-pr --key K [--dry-run]` | owner | Crée la pull request GitHub et pousse la revue |
| `lr install-skills [--for claude\|codex] [--dir d]` | tous | Installe les skills owner et reviewer |
| `lr self-update [--force]` (PR D) | humain | Met à jour LoopReview depuis npm, puis réinstalle les skills |
| `lr serve [--port 4747] [--no-open]` | humain | Interface web |
| `lr sync [--remote origin]` | humain | Récupère puis pousse les revues partagées (refs/loopreview) |
| `lr help`, `lr version` | tous | Aide, version |

Commandes supprimées, sans alias : `open`, `list`, `show`, `describe`, `diff`, `comment`, `reply`,
`resolve`, `reopen`, `submit`, `threads`, `feedback`, `wait`, `push`, `pull`, `link`, `pr`, `guide`.
Une commande inconnue répond avec la liste ci-dessus. Les options `--as` et `--human` disparaissent :
une commande d'agent s'identifie par sa clé, l'humain passe par l'interface.

`--json` reste disponible sur toutes les commandes : même contenu, en JSON.

`<id>` (pour `start-reviewing`) accepte le numéro local, l'uid ou un préfixe d'uid d'au moins 4
caractères, comme aujourd'hui.

## 2. Participants et clés

### Participants (partagés)

```ts
interface Participant {
  pid: Uid;                      // 10 caractères base32, comme les uid de revue
  role: "owner" | "reviewer";
  name: string;                  // --name, sinon "owner" ou "reviewer N" (ordre d'arrivée)
  agent: true;
  joinedAt: string;
  /** Arrêt : stop-reviewing, injoignable (PR B) ou revues relancées par l'humain. */
  stopped?: { at: string; reason: "stopped" | "unreachable" | "relaunched" };
}
Review.participants: Participant[]
```

`Actor` gagne `pid?: Uid`. Les fils, commentaires, rounds et versions de manifeste écrits par un agent
portent son `pid`. La comparaison d'auteurs se fait par `pid` quand les deux en ont un, sinon par nom
(humain). L'humain n'est pas un participant : il garde l'identité `user.name` de git, `agent: false`.

Une revue a un seul owner, créé par le premier `publish`. Un reviewer arrêté reste dans la liste
(historique, règles d'approbation) ; il ne reçoit plus de notification et sa clé n'accepte plus que
`resume`.

### Clés (locales)

Format : `<uid de la revue>.<pid>.<secret>`, secret de 10 caractères base32. La clé désigne la revue
et le participant : aucune commande qui prend `--key` ne prend d'id de revue.

Elles vivent dans `.git/loopreview/local.json` (git-common-dir), jamais dans la revue ni dans le
snapshot :

```json
{ "keys": { "<clé>": { "review": "<uid>", "pid": "<pid>", "notify": { "kind": "url", "url": "…" },
                       "delivery": { "lastOk": null, "lastError": null } } } }
```

Ce n'est pas un secret de sécurité (le fichier est lisible par qui a le dépôt) : c'est un identifiant
que `lr` donne et que l'agent ne peut pas inventer ni confondre avec celui d'un autre. Une clé inconnue
sur cette machine répond : « clé inconnue ici : elle a été créée sur une autre machine ou dans un autre
dépôt ».

Toutes les écritures de `local.json` passent par le même verrou que les revues.

### Contact (`--notify`)

Exigé par `publish` (création) et `start-reviewing`. Formes :

- `url:<https://…>` : `lr` envoie un POST JSON (PR B).
- `cmd:<commande>` : `lr` lance la commande (PR B). Les marqueurs `{message}` (une ligne, citée pour le
  shell de la plateforme) et `{file}` (chemin cité d'un fichier Markdown qui contient toute la
  notification) sont remplacés.
- `owner` (reviewer seulement) : les notifications de ce reviewer vont à l'owner, qui relance un
  subagent avec `lr resume --key K`. Pour les subagents éphémères, qui ne peuvent pas être réveillés.

Pas de `none` : un participant qu'on ne peut pas joindre bloque la boucle sans que personne le sache.
`LR_NOTIFY` remplace l'option quand elle est absente. Un `--notify` passé à `resume` met le contact à
jour (l'agent a changé de session).

## 3. `lr publish`

Un seul fichier JSON, validé en entier. En cas d'erreur, `lr` liste toutes les erreurs avec leur
chemin JSON et n'enregistre rien (sortie 1).

### Création (sans `--key`)

```json
{ "title": "Export CSV", "base": "master", "description": "…", "manifest": { "version": 1, "review": "code", … } }
```

- `title` et `manifest` requis. `base` : branche par défaut du dépôt si absente (affichée en sortie).
- La revue suit la branche courante. Refus : HEAD détaché, branche = base, revue déjà ouverte sur
  cette branche (le message donne son id et dit d'utiliser la clé de son owner).
- Sortie : id, uid, branches, et la clé owner, avec la consigne de la garder.
- Crée le premier round de l'owner : la première publication.

### Owner (avec sa clé)

```json
{ "manifest": { … },
  "replies": [ { "thread": "T3", "action": "fixed", "commit": "a1b2c3d", "body": "Corrigé." },
               { "thread": "T4", "action": "dispute", "body": "…" },
               { "thread": "T5", "body": "Une précision…" } ],
  "message": "Deuxième passe : corrections des retours de reviewer 1." }
```

- Tout est facultatif, mais il faut quelque chose de nouveau : un manifeste, une réponse, ou des
  commits pas encore publiés. Sinon : « rien à publier ».
- `action` d'une réponse owner : `fixed`, `dispute`, ou absent (simple réponse). `commit` seulement avec
  `fixed`.
- Chaque publication est un round de l'owner (`role: "author"`) et publie la tête courante de la
  branche : `Round.revision` est la révision publiée.
- Branche : si la branche courante n'est pas celle de la revue, refus : « la revue suit `feat/a`, vous
  êtes sur `feat/b` : relancez avec `--branch feat/b` pour la rattacher ». `--branch` rattache la revue
  (remplace `lr link`).
- Refus si la limite de rounds est atteinte sans revue prête : « limite de N publications atteinte :
  l'humain doit trancher dans l'interface ».
- Refus si la revue est fermée.

### Reviewer (avec sa clé)

```json
{ "publication": 2,
  "verdict": "changes",
  "body": "Deux points bloquants.",
  "comments": [
    { "path": "src/export.ts", "line": 12, "endLine": 14, "side": "new", "kind": "fix", "body": "…", "suggestion": "…" },
    { "target": "@node:flux/manifest", "kind": "question", "body": "…" } ],
  "replies": [ { "thread": "T3", "action": "resolve", "body": "OK." },
               { "thread": "T4", "action": "reopen", "body": "Toujours là." } ] }
```

- `publication` et `verdict` requis. `publication` est le numéro de la publication de l'owner que le
  reviewer a reçue dans son contexte (1 pour la création, puis chaque `publish` de l'owner) : un seul
  champ, sans ambiguïté, même quand deux publications ont la même révision (manifeste republié sans
  commit). Les lignes des commentaires se rapportent à la révision de cette publication, et `lr` les
  reporte si l'owner a publié depuis. Les cibles (`@attention:<i>`…) se résolvent sur le manifeste de
  cette publication ; le texte d'un point d'attention enregistré est celui de cette version.
- `verdict` : `approve`, `changes` ou `comment`. `approve` n'est accepté que sur la dernière
  publication : « publication 1 périmée : la dernière est 2, relisez avec lr resume ». `changes` et
  `comment` restent acceptés sur une publication antérieure. Le round du reviewer enregistre l'uid
  de la publication relue (`Round.publication`, partagé dans le snapshot) : il ne compte que pour
  cette publication, jamais pour une autre de même révision.
- Sur la dernière publication, une revue doit faire avancer la boucle (sinon owner et reviewer
  s'attendent l'un l'autre) :
  - chacun des fils du reviewer qui attend sa réaction (marqué `fixed` par l'owner, ou auquel l'owner
    a répondu en dernier) reçoit `resolve`, `reopen` ou une réponse : « T1 : l'owner l'a marqué
    corrigé, répondez-y : resolve, reopen ou une réponse » ;
  - `approve` est refusé si un de ses fils `fix` reste ouvert ou corrigé selon l'owner après l'envoi :
    « approve laisse T1 bloquant : resolve s'il convient, sinon changes avec reopen » ;
  - `changes` exige un fil bloquant qui le reste après l'envoi et que l'owner doit traiter : un
    nouveau `fix`, un fil rouvert, ou un `fix` ouvert qui n'attend pas le reviewer (ou auquel il
    répond dans l'envoi) : « changes demande au moins un commentaire `fix` (ou un fil `fix` rouvert) ;
    sinon utilisez comment ». Cette règle vaut aussi sur une publication antérieure ;
  - `comment` sans commentaire ni réponse est refusé : « revue vide : approve, ou changes avec un
    commentaire fix, ou comment avec au moins un commentaire ».
- `comments[]` : sur du code (`path`, `line`, `endLine` facultatif, `side` = `new` par défaut) ou sur
  un bloc du manifeste (`target`, mêmes formes que la CLI actuelle : `@summary`, `@attention:<i>`,
  `@media:<id>`, `@component:<id>`, `@node:<schéma>/<nœud>`). `kind` requis.
- `replies[]` : `action` = `resolve`, `reopen`, ou absent. Un reviewer ne résout ou ne rouvre que les
  fils qu'il a ouverts (refus explicite sinon) ; il peut répondre à tous. L'humain, dans l'interface,
  peut tout résoudre.
- Refus si le reviewer est arrêté, si la revue est fermée, ou si `publication` n'existe pas.

### Rôle et forme

Le rôle vient de la clé. Un champ de l'autre rôle est une erreur explicite : « `verdict` : réservé aux
reviewers, cette clé est celle de l'owner » ; « `manifest` : réservé à l'owner ».

## 4. Type de revue (manifeste)

Le manifeste gagne `review: "architecture" | "code"`, **requis**.

- `architecture` : revue anticipée. `symbols` interdit. Les commits sont permis (l'owner peut continuer
  à coder pendant la revue). Le round de l'owner a `scope: "architecture"`, et les verdicts des
  reviewers sur cette publication aussi.
- `code` : la branche doit avoir au moins un commit par rapport à la base.

Le guide (skill owner) donne la règle : une revue d'architecture tant que le code n'est pas prêt, puis
une publication `code` quand il l'est.

## 5. Publication, commits et approbation

### Ce qui est publié

Seul `publish` de l'owner publie : les commits faits entre deux publications ne notifient personne et
ne sont pas relus. La révision publiée est la dernière `Round.revision` d'un round owner.
`unpublishedCommits` = commits entre la tête publiée et la tête courante de la branche (calculé, dans
`ReviewSummary`).

### Rounds et limite

`round` = nombre de publications de l'owner. `maxRounds` (5 par défaut) limite ce nombre : au-delà,
et si la revue n'est pas prête, l'humain doit trancher.

### Prête pour la PR

Sur la dernière révision publiée, en ignorant tout ce qui précède le dernier « relancer les revues » :

1. Verdict humain : le dernier verdict d'un humain (hors `comment`) sur la dernière publication
   l'emporte. `approve` : prête, quels que soient les fils ouverts. `changes` : pas prête.
2. Sinon, prête si : au moins un reviewer, **tous** les reviewers (actifs et arrêtés, hors
   `relaunched`) ont `approve` comme dernier verdict sur la dernière publication, aucun fil bloquant,
   aucun fil contesté.
3. Dans tous les cas : la dernière publication est une revue `code` (un verdict, humain compris, sur
   une publication `architecture` ne vaut jamais pour le code), aucun commit non publié, et la
   branche contient encore la tête publiée (`publishedHeadLost` dans `ReviewSummary` après un reset
   ou un rebase : « la branche ne contient plus la tête publiée … : publiez l'état actuel »). L'owner
   peut alors republier l'état actuel. Une branche locale simplement en retard sur la tête publiée
   (la tête courante en est un ancêtre) n'a rien perdu : `branchBehind`, sans alerte de reset ;
   `create-pr` et `publish` la refusent, en donnant la commande qui marche même sans remote :
   `git merge --ff-only <tête publiée>` pour la rattraper, et pour annuler un commit publié, la
   rattraper puis `git revert <sha>` et `lr publish` (sans réécrire l'historique).

`notReady` distingue « reviewer 1 demande des changements » de « en attente de l'approbation de
reviewer 2 ». Les noms affichés des agents viennent de leur participant (par `pid`), et les verdicts
sont regroupés par `pid`, jamais par nom.

`stop-reviewing` sans approbation sur la dernière publication donne `needsHuman` : « pas de
consensus : reviewer 2 a arrêté sans approuver ». Les autres cas de `needsHuman` restent (fils
contestés, limite de rounds).

### Décision humaine (interface, PR C)

- **Approuver** : round humain `approve` sur la dernière publication. Refusé sur une publication
  `architecture` (un verdict humain n'y vaut pas pour le code : l'architecture s'approuve depuis
  « Envoyer la revue ») et quand l'humain a des brouillons (ils partiraient avec sans qu'il le veuille).
- **Relancer les revues** : enregistre `Review.relaunchedAt`. Les reviewers existants passent à
  `stopped.reason = "relaunched"`, leurs verdicts ne comptent plus. L'owner est notifié pour lancer de
  nouveaux reviewers. La limite de rounds ne compte que les publications qui suivent la relance :
  relancer à la limite donne une nouvelle série de `maxRounds` publications.
- Les deux boutons sont mis en avant quand `needsHuman`, et restent proposés tant que la revue ouverte
  d'un owner n'est pas prête : l'humain peut trancher sans attendre les agents.

## 6. Contexte renvoyé (`start-reviewing`, `resume`)

Markdown (ou JSON avec `--json`), en entier, sans pagination :

- en-tête : revue, branches, rôle, nom, clé, état (prête, rounds, `needsHuman`, reviewers et leur dernier
  verdict, commits non publiés) ;
- le manifeste courant en JSON ;
- la dernière publication à relire (son numéro, à renvoyer dans `publication`, sa révision et son
  type de revue) et les commandes git exactes pour lire le code :
  `git diff <merge-base>..<tête publiée>`, et pour un reviewer qui a déjà relu,
  `git diff <tête relue>..<tête publiée>` ;
- les fils non résolus avec tous leurs commentaires, leur position dans la révision publiée et
  s'ils ont été ouverts par le participant (lui seul les résout ou les rouvre) ;
- owner : les rounds des reviewers depuis sa dernière publication (texte du `feedback` actuel) ;
- reviewer : les publications de l'owner depuis sa dernière revue (message, réponses) ;
- en fin, la commande suivante attendue, avec un exemple de fichier pour `publish`. L'exemple du
  reviewer ne propose `resolve` / `reopen` que sur ses propres fils (sinon pas de `replies`). Pour
  l'owner d'une revue d'architecture : architecture approuvée, implémenter puis publier un manifeste
  `review: "code"` ; changements demandés, corriger puis republier l'architecture.

`start-reviewing` sur une revue fermée : refus. `resume` marche toujours (lecture).

## 7. `close`, `create-pr`, `sync`

- `close --key` (owner) ferme, `--undo` rouvre. L'humain le fait depuis l'interface.
- `create-pr --key` (owner) : refus si la revue n'est pas prête (le message dit pourquoi, règle du §5),
  s'il reste des commits non publiés, ou si la branche n'est pas poussée. Corps de PR comme `lr pr`
  aujourd'hui. Pousse ensuite la revue (`Share.push`) ; un échec de ce push est signalé sans annuler la
  PR. `--dry-run` affiche la commande et le corps. Plus de `--force`. L'humain crée la PR depuis
  l'interface.
- `sync` : `Share.pull` puis `Share.push` de toutes les revues, comme le bouton « Synchroniser ».

## 8. Snapshot et fusion

Le snapshot gagne `participants` et `relaunchedAt`. Fusion : union des participants par `pid`,
`stopped` le plus ancien gagne (un arrêt ne s'annule pas), `relaunchedAt` le plus récent gagne. Deux
participants de même nom (créés sur deux machines) sont départagés : dans l'ordre d'arrivée, le plus
récent prend le suffixe des 4 premiers caractères de son pid. Les rounds des reviewers gardent
`publication` (l'uid de la publication relue). Les clés et contacts ne sont jamais exportés.

## 9. Skills

Les skills remplacent `lr guide` et `docs/agents.md` :

- `skills/loopreview-owner/SKILL.md` : créer la revue, écrire le manifeste (format complet), lancer des
  reviewers (subagents avec `lr start-reviewing`, `--notify owner` s'ils sont éphémères), répondre,
  republier, créer la PR, réagir aux notifications.
- `skills/loopreview-reviewer/SKILL.md` : rejoindre, lire le contexte, lire le code avec git, envoyer
  une revue, `resume`, `stop-reviewing`.

Chaque fichier a un en-tête YAML (`name`, `description`) lisible par Claude Code et Codex.
`lr install-skills` copie les deux dossiers :

- `--for claude` : `~/.claude/skills/` ; `--for codex` : `~/.codex/skills/` ; sans `--for` : chaque
  dossier qui existe parmi `~/.claude` et `~/.codex` ; aucun : erreur qui demande `--for` ou `--dir`.
- `--dir d` : copie dans `d`.
- Écrase les versions précédentes, affiche les chemins écrits. Les cibles installées sont retenues dans
  `~/.loopreview/skills.json` pour `self-update`.

Un test vérifie que les skills citent les commandes et options qui existent (pas de commande
supprimée).

## 10. Notifications (PR B)

### Quand

| Événement | Destinataires |
|---|---|
| Publication de l'owner | reviewers actifs |
| Revue d'un reviewer (CLI) ou d'un humain (interface) | owner |
| `stop-reviewing` | owner |
| Reviewer injoignable | owner |
| Humain : approuver, relancer les revues, fermer, rouvrir | owner (et reviewers actifs pour fermer) |

L'auteur d'un événement n'en est jamais notifié. `lr close` de l'owner ne notifie personne (il n'est
pas dans le tableau). Le serveur envoie déjà les notifications de la revue humaine (approbation
comprise : `event: "approved"`), de fermer et de rouvrir ; « relancer les revues » a son événement
(`relaunched`), branché avec son bouton (PR C).

Contenu (corps du POST, en JSON) : `event` (`publication`, `review`, `approved`, `stopped`,
`unreachable`, `relaunched`, `closed`, `reopened`), `review` (`id`, `uid`, `title`), `recipient`
(`pid`, `role`, `name`), `message` (une ligne, qui finit par la commande à lancer :
`lr resume --key <sa clé>`), `context` (le Markdown de `resume` pour ce destinataire).

Reviewers en `--notify owner` : l'owner reçoit l'événement pour eux, en **une** notification par
événement (pas une par reviewer, pour ne pas réveiller l'owner plusieurs fois en même temps), avec
`relay: { via: "owner", reviewers: [{ pid, name, key, command }] }` et la consigne « relancez un
subagent par reviewer avec sa clé : `lr resume --key …` ». `recipient` et `context` sont alors ceux
de l'owner. Pas de relais quand l'owner reçoit déjà l'événement (fermeture).

### Envoi

- `url` : POST JSON, délai 10 s, succès = 2xx.
- `cmd` : lancée par le shell de la plateforme, sans attendre la fin : succès si elle tourne encore
  après 10 s ou si elle s'est terminée avec le code 0 ; échec si elle sort avant avec un autre code ou
  ne démarre pas.
- Citation des marqueurs : les valeurs passent toujours par l'environnement (`LR_MESSAGE`,
  `LR_FILE`), jamais dans le texte de la commande.
  - sh : `"$LR_MESSAGE"` et `"$LR_FILE"`. sh n'analyse jamais à nouveau le résultat d'un
    développement : aucun contexte autour du marqueur ne peut exécuter la valeur.
  - cmd.exe : `"%LR_MESSAGE%"` et `"%LR_FILE%"`. cmd.exe ne réinterprète pas le texte d'une
    variable développée, et entre guillemets `& | < > ^` restent littéraux. Les guillemets du
    message deviennent des apostrophes : c'est la seule façon sûre d'empêcher d'en sortir, même
    quand la commande est un fichier `.cmd` qui relaie `%*`.
  - Windows, lancement : la commande est écrite dans un fichier `run.cmd` (dans le dossier privé
    `lr-notify-*` de l'envoi), lancé par `cmd.exe /d /c cmd.exe /d /c <fichier>`, sans `detached`.
    Node place l'enfant dans un job tué à la sortie de `lr` ; le cmd.exe intérieur en sort et va au
    bout de la commande (`a & b`, un `.cmd` en plusieurs étapes), l'extérieur transmet le code de
    sortie. Comme dans tout fichier batch, `%` y a un sens : les `%` littéraux de la commande sont
    doublés (`%%`) à l'écriture, ce qui leur garde le sens de la ligne de commande (`%PATH%` est
    développé, `100%` reste `100%`) ; `%1` ou `%*` ne désignent rien.
- Règles de la commande, vérifiées par `parseNotify` et à l'envoi (pour un contact déjà enregistré) :
  - un marqueur est un mot à part : précédé du début ou d'un espace, suivi de la fin ou d'un espace
    (`x{message}`, `\{message}`, `'{file}'` sont refusés) ;
  - il n'est pas dans une chaîne entre guillemets de la commande (`"Note: {message} x"`) ;
  - sous Windows, la commande ne contient ni `^` ni guillemet non fermé (seul `"` compte pour
    cmd.exe, pas `'`) : sinon la protection des guillemets ne tient plus.
- `url` : dès que le code HTTP est connu, la réponse et la socket sont fermées (un corps sans fin ne
  retient pas `lr`).
- `{file}` : un fichier Markdown dans un dossier temporaire `lr-notify-*`, laissé en place (la
  commande peut le lire après le retour de `lr`) ; ceux de plus d'un jour sont retirés au prochain
  envoi.
- Les envois partent après l'enregistrement, en parallèle. La commande qui les déclenche affiche le
  résultat de chacun et ne sort pas en erreur pour un envoi raté.
- `delivery.lastOk` / `lastError` (et `lastErrorAt`) sont mis à jour dans `local.json` ; un succès
  efface l'erreur. `notified` y garde les événements déjà envoyés à ce participant (uid de round,
  `stopped:<pid>`) : le même événement ne part jamais deux fois. Il est noté sous le verrou avant
  l'envoi (deux `lr sync` en même temps n'envoient qu'une fois), même si l'envoi échoue ensuite.
- Le serveur répond sans attendre les envois (jusqu'à 10 s) ; leur résultat arrive dans la vue.
- Les envois d'un même événement partent en parallèle ; les notifications « injoignable » qui en
  découlent partent ensuite, l'une après l'autre.

### Échec

- Reviewer : sur une publication à relire, il passe à `stopped.reason = "unreachable"`, l'owner est
  notifié. Sur la fermeture, l'échec est seulement noté dans sa clé : il n'avait plus rien à relire.
- Owner : l'échec est enregistré, l'interface affiche « l'owner n'a pas pu être prévenu »
  (`ReviewSummary.ownerUnreachable`, lu dans `local.json` : seulement sur la machine de l'owner) ;
  le prochain événement réessaie.
- Relais `owner` raté : c'est un échec vers l'owner (enregistré dans sa clé) ; le reviewer, joignable
  par lui, n'est pas arrêté.

### Autre machine

Les contacts sont locaux : une notification part de la machine où l'événement a lieu. `lr sync`
notifie ensuite les participants locaux des événements importés (publication, revue, arrêt) qu'ils n'ont pas
encore reçus. Un participant dont la clé n'est pas ici est affiché « sa clé est sur une autre
machine ». Plusieurs publications importées d'un coup donnent une seule notification (la dernière) ;
les plus anciennes sont notées reçues. Le bouton « Synchroniser » fait de même.

## 11. Interface (PR C)

- Panneau des participants : owner et reviewers, état (actif, arrêté, injoignable, relancé), dernier
  verdict sur la dernière publication.
- Bandeaux : commits non publiés (« 2 commits pas encore publiés par l'owner »), owner injoignable,
  manifeste en retard (existant).
- Décision humaine quand `needsHuman` : boutons Approuver et Relancer les revues.
- Boutons Créer la PR (si prête) et Fermer / Rouvrir.
- Revue dont la branche a disparu : liste des branches locales pour la rattacher.
- L'envoi d'une revue humaine notifie l'owner (PR B côté serveur).

## 12. Mises à jour (PR D)

- Paquet npm `loopreview` : `files` = `dist`, `skills`, `README.md` ; version lue de `package.json` au
  build (esbuild `define`, `lr version`). `prepublishOnly` lance `npm run check`.
- `lr self-update [--force]` : `npm install -g loopreview@latest` (npm du PATH ; sous Windows
  `npm.cmd` par le shell, avec des arguments fixes), puis réinstalle les skills des cibles de
  `~/.loopreview/skills.json` en lançant le **nouveau** binaire (`node <npm root -g>/loopreview/dist/lr.js
  install-skills --dir <cible>`), pas le code déjà en mémoire. Affiche la version avant → après.
  - Mode d'installation, d'après le dossier du paquet qui tourne : un dossier git, ou une copie hors de
    tout `node_modules` (`npm link` lance le clone), est une installation de développement : refus
    avec la marche à suivre (`git pull`, `npm install`, `npm run build`). Un `node_modules` qui n'est
    pas celui de `npm root -g` (dépendance d'un projet, cache de npx) : refus, `npm install -g` ne le
    mettrait pas à jour.
  - La dernière version vient de npm lui-même (`npm view loopreview@latest version`, même appel sûr
    que l'installation) : même registre, proxy et authentification (`.npmrc`) que `npm install`.
  - Déjà à jour (cette version n'est pas plus récente) : le dit, sans rien réinstaller. `--force`
    réinstalle quand même, et passe outre un `npm view` en échec.
  - Après l'installation, la version est relue avec le nouveau binaire (`--version`). Si elle n'a pas
    changé alors que npm en annonçait une plus récente (miroir en retard, droits sur `npm root -g`,
    autre Node) : erreur qui l'explique, skills non réinstallés.
  - Une cible de skills dont le dossier parent n'existe plus (`~/.codex` supprimé) n'est pas recréée :
    elle est retirée de `skills.json`, et la sortie le dit. Une cible en échec est signalée (sortie 1)
    sans arrêter les autres.
- Vérification : `lr serve` interroge `https://registry.npmjs.org/loopreview/latest` (délai 5 s,
  `User-Agent: loopreview/<version>`, aucune autre donnée) au démarrage puis au plus une fois par 24 h
  tant qu'il tourne (minuterie `unref`, consultée toutes les heures), et garde le résultat dans
  `~/.loopreview/update.json` (`checkedAt`, `latest`, `error?`). Un échec est noté sans rien afficher,
  garde la dernière version connue et attend lui aussi 24 h. Comparaison semver, pré-versions
  comprises. Le terminal de `lr serve` annonce « Version X disponible : lr self-update » (une fois par
  version) ; l'interface lit `GET /api/update` (`{ current, latest, available, checkedAt }` ou `null`)
  et reçoit l'événement `update` quand l'état change : un bandeau discret sur la liste des projets et
  la page d'un projet, refermable pour la session (il revient pour une version plus récente). Les
  commandes des agents n'en parlent pas. `LR_NO_UPDATE_CHECK=1` désactive la vérification
  (`lr self-update` reste possible). `LR_REGISTRY_URL` change le registre (tests, miroir).
- La publication sur npm reste une action de l'humain.

## Tests attendus

- Clés : format, clé inconnue, clé d'une autre revue, rôle déduit de la clé, champs de l'autre rôle
  refusés.
- `publish` création : refus (HEAD détaché, branche = base, revue déjà ouverte), sortie avec la clé.
- `publish` owner : rien à publier, branche différente sans et avec `--branch`, limite de rounds,
  publication de commits seuls, réponses `fixed` / `dispute`.
- `publish` reviewer : lignes reportées depuis une révision publiée antérieure, révision non publiée
  refusée, reviewer arrêté refusé, toutes les erreurs listées.
- Type de revue : `review` requis, symboles refusés en architecture, `code` sans commit refusé.
- Approbation : tous les reviewers, reviewer arrêté sans approbation (`needsHuman`), verdict humain
  prioritaire, relance qui efface les verdicts, commit non publié qui bloque.
- `start-reviewing` / `resume` : contexte complet (manifeste, commandes git, fils, rounds), mise à jour
  du contact.
- `create-pr --dry-run` : refus et corps.
- Snapshot : participants et relance partagés et fusionnés, clés et contacts jamais exportés.
- Skills : seules des commandes existantes, installation dans `--dir`.
- PR B : url (serveur http de test), cmd (script de test), `owner`, échec qui arrête un reviewer et
  prévient l'owner, `sync` qui notifie.
- PR D : vérification de version avec un registre factice (plus récente, identique, 500, délai
  dépassé, JSON invalide), comparaison semver, cache de 24 h (horloge injectée), `LR_NO_UPDATE_CHECK`,
  annonce de `lr serve`, `/api/update` et bandeau, `self-update` simulé (global, développement, déjà
  à jour).
