export const USAGE = `lr : revues de code locales entre deux branches, pour humains et agents.

Usage : lr <commande> [options]

Owner (l'agent qui écrit le code)
  publish --file p.json --notify <contact> [--name n]
                                   Crée la revue de la branche courante et renvoie votre clé d'owner
  publish --key K --file p.json [--branch b]
                                   Publie : nouveau manifeste et/ou réponses aux fils, et les commits faits
                                   depuis. --branch rattache la revue à la branche courante
  close --key K [--undo]           Abandonne la revue, ou la rouvre
  create-pr --key K [--dry-run]    Crée la pull request GitHub (gh) quand la revue est prête, puis pousse la revue

Reviewer
  start-reviewing <id> --notify <contact> [--name n]
                                   Rejoint la revue : renvoie votre clé de reviewer et tout le contexte
  publish --key K --file revue.json
                                   Envoie votre revue en un seul appel : verdict, commentaires, réponses
  stop-reviewing --key K           Vous ne relisez plus (ce n'est pas une approbation)

Tous les agents
  resume --key K [--notify <contact>]
                                   Tout le contexte du participant ; --notify change le contact
  install-skills [--for claude|codex] [--dir d]
                                   Installe les skills owner et reviewer (mode d'emploi des agents)

Humains
  serve [--port 4747] [--no-open]  Interface web sur http://127.0.0.1:<port>
  sync [--remote origin]           Récupère puis pousse les revues partagées (refs/loopreview)
  self-update [--force]            Met à jour LoopReview (npm install -g loopreview@latest), puis réinstalle
                                   les skills ; --force réinstalle même si la version est déjà la dernière

  help, version

Contact (--notify, ou la variable LR_NOTIFY), prévenu à chaque événement de la revue :
url:<https://…> (POST JSON), cmd:<commande> (marqueurs {message} et {file}, cités par lr), ou
owner (reviewer seulement : l'owner relance le subagent).

La clé vient de lr : elle désigne la revue et le participant. <id> est le numéro local (#3), l'uid
de la revue ou un préfixe d'uid d'au moins 4 caractères. --json : même contenu, en JSON.

lr serve vérifie une fois par jour si une nouvelle version est publiée sur npm (LR_NO_UPDATE_CHECK=1
pour ne pas vérifier).
`;
