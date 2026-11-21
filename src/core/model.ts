/** Données persistées et vues partagées entre la CLI, le serveur et l'interface web. */

export type Kind = "fix" | "suggest" | "question" | "nit" | "praise";
/** Types lisibles : « nit » et « praise » ne se créent plus, mais d'anciens fils (ou un dépôt partagé) peuvent en avoir. */
export const KINDS: Kind[] = ["fix", "suggest", "question", "nit", "praise"];
/** Types qu'on peut donner à un nouveau commentaire. */
export const INPUT_KINDS: Kind[] = ["fix", "suggest", "question"];

export type ThreadStatus = "open" | "fixed" | "disputed" | "resolved";
export const THREAD_STATUSES: ThreadStatus[] = ["open", "fixed", "disputed", "resolved"];

export type Verdict = "comment" | "approve" | "changes";
export const VERDICTS: Verdict[] = ["comment", "approve", "changes"];

export type Side = "new" | "old";

/** Action portée par un commentaire de fil : elle change le statut du fil. */
export type CommentAction = "fixed" | "dispute" | "resolve" | "reopen";

export interface Actor {
  name: string;
  agent: boolean;
  /** Participant agent (owner ou reviewer) : son identifiant, donné par `lr`. Absent pour un humain. */
  pid?: Uid;
}

export type ParticipantRole = "owner" | "reviewer";

/** Raison de l'arrêt d'un reviewer : `lr stop-reviewing`, injoignable, ou revues relancées par l'humain. */
export type StopReason = "stopped" | "unreachable" | "relaunched";

/** Un agent qui participe à la revue. Partagé entre machines ; ses clés et son contact restent locaux. */
export interface Participant {
  pid: Uid;
  role: ParticipantRole;
  /** `--name`, sinon « owner » ou « reviewer N » (ordre d'arrivée). */
  name: string;
  agent: true;
  joinedAt: string;
  /**
   * Reviewer : la dernière relance que sa machine connaissait quand il a rejoint (absente : aucune).
   * Il est antérieur à une relance si elle est plus récente que celle-ci, sans comparer d'horloges.
   */
  knownRelaunch?: string;
  /** Un arrêt ne s'annule pas : la clé n'accepte plus que `lr resume`. */
  stopped?: { at: string; reason: StopReason };
}

/** Moyen de prévenir un participant (`--notify`). `owner` : les notifications du reviewer vont à l'owner. */
export type Notify = { kind: "url"; url: string } | { kind: "cmd"; command: string } | { kind: "owner" };

/** Une clé de participant, dans `.git/loopreview/local.json` : jamais dans la revue ni dans le snapshot. */
export interface LocalKey {
  review: Uid;
  pid: Uid;
  notify: Notify;
  /** Dernier envoi réussi, dernier échec (effacé au succès suivant). */
  delivery: { lastOk: string | null; lastError: string | null; lastErrorAt?: string | null };
  /** Événements déjà notifiés à ce participant (uid de round, `stopped:<pid>`) : jamais deux fois. */
  notified?: string[];
}

export interface LocalData {
  keys: Record<string, LocalKey>;
}

/** Un état de la branche relue. Une nouvelle révision apparaît quand la tête de branche bouge. */
export interface Revision {
  n: number;
  /** Commit de tête de la branche relue. */
  head: string;
  /** merge-base entre la base et la tête. */
  base: string;
  at: string;
}

/** Identifiant global (10 caractères base32) : le même sur toutes les machines, contrairement aux numéros locaux. */
export type Uid = string;

export interface Comment {
  id: number;
  uid: Uid;
  author: Actor;
  body: string;
  at: string;
  /** Brouillon : visible seulement par son auteur jusqu'à l'envoi de sa revue. */
  draft: boolean;
  action?: CommentAction;
  fixedIn?: string;
  suggestion?: string;
  /** Statut du fil avant l'action de ce commentaire : supprimer le brouillon le rétablit. */
  prevStatus?: ThreadStatus;
}

export interface SnippetLine {
  line: number;
  text: string;
}

/**
 * Cible d'un fil hors lignes : un bloc du manifeste plutôt qu'une plage de code.
 * `attention.index` est l'indice (à partir de 0) dans `manifest.attention` ; `attention.text` garde le
 * texte du point au moment du fil, pour qu'un point supprimé ou déplacé rende le fil « absent »
 * au lieu de le rattacher à un autre point.
 */
export type ThreadTarget =
  | { type: "summary" }
  | { type: "attention"; index: number; text?: string }
  | { type: "media"; id: string }
  | { type: "component"; id: string }
  | { type: "node"; diagram: string; id: string };
export type ThreadTargetType = ThreadTarget["type"];
export const TARGET_TYPES: ThreadTargetType[] = ["summary", "attention", "media", "component", "node"];

export interface Thread {
  id: number;
  uid: Uid;
  /** Vide pour un fil ciblé (`target`), comme `sha` et `snippet` ; `start` et `end` valent alors 0. */
  path: string;
  side: Side;
  start: number;
  end: number;
  /** Révision à laquelle le fil a été ancré. */
  revision: number;
  /** Commit dans lequel `start..end` est valable (tête pour side=new, merge-base pour side=old). */
  sha: string;
  snippet: SnippetLine[];
  kind: Kind;
  status: ThreadStatus;
  draft: boolean;
  author: Actor;
  quote?: string;
  /** Fil sur un bloc du manifeste (résumé, média, composant…) au lieu de lignes de code. */
  target?: ThreadTarget;
  /** Le premier commentaire porte le texte du fil. */
  comments: Comment[];
  createdAt: string;
}

/** Portée d'un round : absente pour une revue du code, "architecture" pour une revue anticipée du manifeste. */
export type RoundScope = "architecture";
export const ROUND_SCOPES: RoundScope[] = ["architecture"];

/**
 * Une revue envoyée (un « round ») : publie d'un coup les brouillons de son auteur. Un round de
 * l'owner (`role: "author"`, `author.pid` de l'owner) est une publication : `revision` est la
 * révision publiée.
 */
export interface Round {
  id: number;
  uid: Uid;
  author: Actor;
  /** "author" quand l'auteur de la branche répond, "reviewer" sinon. */
  role: "author" | "reviewer";
  verdict: Verdict;
  body: string;
  at: string;
  revision: number;
  threadIds: number[];
  /** Réponses et actions publiées : [threadId, commentId]. */
  commentRefs: [number, number][];
  /** Côté auteur : demande de revue d'architecture. Côté relecteur : verdict sur l'architecture. */
  scope?: RoundScope;
  /** Round d'un reviewer : uid de la publication de l'owner relue (absent des rounds écrits avant). */
  publication?: Uid;
}

/* ---------- Manifeste (lr publish) ---------- */

export type AttentionLevel = "risk" | "unsure" | "breaking";
export const ATTENTION_LEVELS: AttentionLevel[] = ["risk", "unsure", "breaking"];
export type ChangeStatus = "added" | "modified" | "removed";
export const CHANGE_STATUSES: ChangeStatus[] = ["added", "modified", "removed"];
export type DiagramStatus = ChangeStatus | "unchanged";
export const DIAGRAM_STATUSES: DiagramStatus[] = ["added", "modified", "removed", "unchanged"];

export interface ManifestAttention {
  level: AttentionLevel;
  text: string;
  /** Identifiants de composants, chemins de fichiers ou `chemin#Symbole`. */
  refs?: string[];
}

export interface ManifestMedia {
  id: string;
  title: string;
  caption?: string;
  /** Identifiant de média (`<sha256-12>.<ext>`) une fois enregistré ; l'un des deux au moins. */
  before?: string;
  after?: string;
}

export interface ManifestComponent {
  id: string;
  name: string;
  status: ChangeStatus;
  description?: string;
  /** Motifs glob (`*`, `**`, `?`) relatifs à la racine du dépôt. */
  files?: string[];
  /** Composants du manifeste ou noms libres. */
  dependsOn?: string[];
}

export interface DiagramNode {
  id: string;
  label?: string;
  status: DiagramStatus;
  component?: string;
  note?: string;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
  /** "unchanged" par défaut (rempli à l'enregistrement). */
  status: DiagramStatus;
}

export interface ManifestDiagram {
  id: string;
  title: string;
  description?: string;
  nodes: DiagramNode[];
  edges?: DiagramEdge[];
}

export interface ManifestTest {
  path: string;
  name: string;
  line: number;
  /** Vaut `line` par défaut (rempli à l'enregistrement). */
  endLine: number;
  explanation?: string;
}

export interface ManifestSymbol {
  path: string;
  name: string;
  line: number;
  endLine: number;
  summary?: string;
  /** Vide si le symbole n'a aucun test (rempli à l'enregistrement). */
  tests: ManifestTest[];
}

/** `architecture` : revue anticipée, sans symboles ; `code` : la branche a au moins un commit. */
export type ReviewType = "architecture" | "code";
export const REVIEW_TYPES: ReviewType[] = ["architecture", "code"];

export interface Manifest {
  version: 1;
  /** Requis à l'envoi ; absent des manifestes enregistrés avant (lus comme `code`). */
  review?: ReviewType;
  summary?: string;
  attention?: ManifestAttention[];
  media?: ManifestMedia[];
  components?: ManifestComponent[];
  diagrams?: ManifestDiagram[];
  symbols?: ManifestSymbol[];
}

/** Une version du manifeste : on n'en modifie jamais une, chaque publication de manifeste en ajoute une. */
export interface ManifestVersion {
  n: number;
  uid: Uid;
  /** Révision de la revue au moment de l'envoi : les lignes des symboles valent pour sa tête. */
  revision: number;
  at: string;
  author: Actor;
  data: Manifest;
}

export interface Review {
  /** Numéro local : la même revue peut être #3 ici et #7 ailleurs. */
  id: number;
  /** Identifiant global, celui de refs/loopreview/<uid>. */
  uid: Uid;
  title: string;
  description: string;
  /** Référence de base telle que saisie (ex. main). */
  base: string;
  /** Référence relue (ex. feat/csv-export). */
  head: string;
  author: Actor;
  state: "open" | "closed";
  maxRounds: number;
  createdAt: string;
  updatedAt: string;
  /**
   * Dernière modification du titre, de la description, de l'état ou de maxRounds : à la fusion de
   * deux machines, la plus récente gagne. Absent des revues anciennes : vaut createdAt.
   */
  metaAt?: string;
  /**
   * Branches telles que nommées à la création, partagées dans le snapshot. `head` et `base` restent
   * locaux : ils suivent un renommage de branche ou `lr publish --branch` sur cette machine seulement.
   */
  shared?: { head: string; base: string };
  revisions: Revision[];
  threads: Thread[];
  rounds: Round[];
  /** Versions du manifeste, la dernière est la courante (absent des revues anciennes : lu comme []). */
  manifests: ManifestVersion[];
  /** Agents de la revue : un owner, des reviewers (absent des revues anciennes : lu comme []). */
  participants: Participant[];
  /** Dernier « relancer les revues » de l'humain : ce qui précède ne compte plus pour l'approbation. */
  relaunchedAt?: string;
  /** viewed[nom][chemin] = blob vu ; « vu » expire quand le fichier change. */
  viewed: Record<string, Record<string, string>>;
  /**
   * Par participant, le dernier round des autres qu'il a reçu (interface) et le
   * dernier qu'il a traité (reçu avant son envoi). Un round arrivé pendant qu'il travaillait
   * reste donc dans sa boîte de réception après son envoi.
   */
  cursors?: Record<string, { delivered: number; handled: number }>;
  nextId: number;
}

/* ---------- Vues calculées ---------- */

export interface ArchitectureState {
  state: "none" | "requested" | "approved" | "changes";
  /** Relecteurs qui ont approuvé (state=approved) ou demandé des changements (state=changes). */
  by: string[];
}

/** État d'un reviewer agent, avec son dernier verdict sur la dernière publication. */
export interface ReviewerInfo {
  pid: Uid;
  name: string;
  state: "active" | StopReason;
  /** Compte pour l'approbation : ni relancé, ni arrivé avant le dernier « relancer les revues ». */
  counted: boolean;
  /** Dernier verdict sur la dernière publication (`comment` seulement s'il n'y a que des commentaires). */
  verdict: Verdict | null;
}

/**
 * Un participant tel que l'interface l'affiche (panneau des participants). Ni clé ni contact : seulement
 * si sa clé est sur cette machine, et le dernier échec d'envoi vers lui s'il y en a un.
 */
export interface ParticipantView {
  pid: Uid;
  role: ParticipantRole;
  name: string;
  joinedAt: string;
  state: "active" | StopReason;
  stoppedAt: string | null;
  /** Reviewer : compte pour l'approbation (toujours vrai pour l'owner). */
  counted: boolean;
  /** Reviewer : dernier verdict sur la dernière publication (null pour l'owner). */
  verdict: Verdict | null;
  /** Sa clé est sur cette machine : il est prévenu d'ici. Sinon, par lr sync sur la sienne. */
  here: boolean;
  /** Reviewer en `--notify owner` : ses notifications passent par l'owner. */
  relayed: boolean;
  /** La dernière notification vers lui a échoué (effacé au succès suivant). */
  lastError: { at: string; error: string } | null;
}

export interface ReviewSummary {
  id: number;
  uid: Uid;
  title: string;
  base: string;
  head: string;
  author: Actor;
  state: Review["state"];
  revision: number;
  /** Révision publiée par l'owner (la dernière s'il n'y a pas d'owner : revue créée depuis l'interface). */
  published: number;
  /** Commits entre la tête publiée et la tête courante de la branche. */
  unpublishedCommits: number;
  /** La branche ne contient plus la tête publiée (reset, rebase) : l'owner doit publier l'état actuel. */
  publishedHeadLost: boolean;
  /** La branche locale est en retard sur la tête publiée (rien n'est perdu : git pull). Bloque create-pr. */
  branchBehind: boolean;
  /** Nombre de publications de l'owner. */
  round: number;
  maxRounds: number;
  counts: Record<ThreadStatus, number>;
  blocking: number;
  approvedBy: string[];
  needsHuman: string | null;
  readyForPr: boolean;
  /** Pourquoi la revue n'est pas prête pour la PR (null si elle l'est). */
  notReady: string | null;
  owner: { pid: Uid; name: string } | null;
  /** La dernière notification vers l'owner a échoué sur cette machine (effacé au succès suivant). */
  ownerUnreachable: { at: string; error: string } | null;
  reviewers: ReviewerInfo[];
  /** Revue d'architecture : dernière demande de l'auteur, puis verdicts des relecteurs après elle. */
  architecture: ArchitectureState;
  updatedAt: string;
  lastActivity: string | null;
  /** La branche relue n'existe plus ici et aucune branche locale unique ne contient sa dernière tête. */
  branchMissing: boolean;
}

export interface DiffLine {
  t: " " | "+" | "-";
  o: number | null;
  n: number | null;
  text: string;
}

export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  header: string;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  oldPath: string;
  status: "added" | "deleted" | "modified" | "renamed";
  binary: boolean;
  oldBlob: string | null;
  newBlob: string | null;
  additions: number;
  deletions: number;
  hunks: Hunk[];
}

export interface FileView extends FileDiff {
  generated: boolean;
  lineCount: number;
  oldLineCount: number;
  viewed: boolean;
  /** Lignes (côté nouveau) ajoutées ou modifiées depuis votre dernière revue. */
  fresh: number[];
  hasFresh: boolean;
}

export interface ThreadPosition {
  side: Side;
  /** Chemin du fichier dans la révision courante (différent de `path` après un renommage). */
  path: string;
  start: number;
  end: number;
  /** Le code sous le fil a changé depuis son ancrage. */
  outdated: boolean;
  /** Le fichier ne fait plus partie du diff. */
  missing: boolean;
}

export interface ThreadView extends Thread {
  pos: ThreadPosition;
}

export interface CommitInfo {
  sha: string;
  subject: string;
  author: string;
  at: string;
}

/** Plage d'un symbole ou d'un test du manifeste, reportée dans la révision courante. */
export interface LinePosition {
  path: string;
  start: number;
  end: number;
  /** Le code de la plage a changé depuis l'envoi du manifeste. */
  outdated: boolean;
}

export interface SymbolPosition extends LinePosition {
  /** Dans l'ordre de `symbols[i].tests`. */
  tests: LinePosition[];
}

export interface ManifestView {
  /** Version courante (la dernière). */
  current: ManifestVersion;
  /** Nombre de versions envoyées. */
  versions: number;
  /** Commits entre la tête de la révision décrite et la tête courante. */
  behind: number;
  /** Positions courantes, dans l'ordre de `current.data.symbols`. */
  symbols: SymbolPosition[];
  /** Composants dont un fichier a changé depuis la révision décrite. */
  changedComponents: string[];
}

/** Un groupe de l'onglet Code en mode « Par composant ». */
export interface CodeGroup {
  /** Composant du manifeste, ou null pour « Hors composants » (toujours en dernier). */
  id: string | null;
  /** Chemins (côté nouveau, ancien pour un fichier supprimé), dans l'ordre du diff. */
  files: string[];
}

export interface ReviewView {
  me: Actor;
  review: Omit<Review, "threads" | "viewed" | "nextId" | "manifests">;
  summary: ReviewSummary;
  files: FileView[];
  threads: ThreadView[];
  commits: CommitInfo[];
  since: { revision: number; commits: number } | null;
  drafts: number;
  /** Manifeste courant et ce qui en découle pour la révision courante ; null sans manifeste. */
  manifest: ManifestView | null;
  /**
   * Fichiers du diff rangés par composant, dans l'ordre de lecture du manifeste, puis
   * « Hors composants ». Null sans manifeste ou sans composant (affichage par fichier seulement).
   */
  codeGroups: CodeGroup[] | null;
  /** Fichiers de test dont toutes les lignes modifiées sont dans des tests déclarés : masqués par composant. */
  hiddenTests: string[];
  /** Owner puis reviewers, dans l'ordre d'arrivée (vide pour une revue créée depuis l'interface). */
  participants: ParticipantView[];
  /** Dernière publication de l'owner : uid (à renvoyer pour approuver), numéro, révision, type de revue (null sans owner). */
  publication: { uid: Uid; n: number; revision: number; review: ReviewType; at: string } | null;
}
