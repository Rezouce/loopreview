/** Données persistées et vues partagées entre la CLI, le serveur et l'interface web. */

export type Kind = "fix" | "suggest" | "question" | "nit" | "praise";
export const KINDS: Kind[] = ["fix", "suggest", "question", "nit", "praise"];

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

export interface Comment {
  id: number;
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

export interface Thread {
  id: number;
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
  /** Le premier commentaire porte le texte du fil. */
  comments: Comment[];
  createdAt: string;
}

/** Une revue envoyée (un « round ») : publie d'un coup les brouillons de son auteur. */
export interface Round {
  id: number;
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
}

export interface Review {
  id: number;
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
  revisions: Revision[];
  threads: Thread[];
  rounds: Round[];
  /** viewed[nom][chemin] = blob vu ; « vu » expire quand le fichier change. */
  viewed: Record<string, Record<string, string>>;
  /**
   * Par participant, le dernier round des autres qu'il a reçu (lr wait, lr feedback) et le
   * dernier qu'il a traité (reçu avant son envoi). Un round arrivé pendant qu'il travaillait
   * reste donc dans sa boîte de réception après son envoi.
   */
  cursors?: Record<string, { delivered: number; handled: number }>;
  nextId: number;
}

/* ---------- Vues calculées ---------- */

export interface ReviewSummary {
  id: number;
  title: string;
  base: string;
  head: string;
  author: Actor;
  state: Review["state"];
  revision: number;
  /** Nombre de revues envoyées par des relecteurs. */
  round: number;
  maxRounds: number;
  counts: Record<ThreadStatus, number>;
  blocking: number;
  approvedBy: string[];
  needsHuman: string | null;
  readyForPr: boolean;
  updatedAt: string;
  lastActivity: string | null;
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

export interface ReviewView {
  me: Actor;
  review: Omit<Review, "threads" | "viewed" | "nextId">;
  summary: ReviewSummary;
  files: FileView[];
  threads: ThreadView[];
  commits: CommitInfo[];
  since: { revision: number; commits: number } | null;
  drafts: number;
}
