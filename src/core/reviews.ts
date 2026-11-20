import { hunksByPath, parseDiff } from "./diff.ts";
import { feedbackForRound, renderFeedback, VERDICT_LABEL, type Placer } from "./feedback.ts";
import { isGenerated } from "./generated.ts";
import * as g from "./git.ts";
import { mapRange } from "./linemap.ts";
import type {
  Actor, Comment, CommentAction, FileDiff, FileView, Hunk, Kind, Review, ReviewSummary, ReviewView, Revision,
  Round, Side, Thread, ThreadPosition, ThreadStatus, ThreadView, Verdict,
} from "./model.ts";
import { KINDS, THREAD_STATUSES, VERDICTS } from "./model.ts";
import { Store, StoreError } from "./store.ts";

export class ReviewError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const iso = () => new Date().toISOString();
const lastRev = (r: Review): Revision => r.revisions[r.revisions.length - 1]!;
/** Une révision précise (celle qu'un relecteur avait sous les yeux), ou la dernière. */
function revisionOf(r: Review, n: number | undefined): Revision {
  if (n === undefined) return lastRev(r);
  const rev = r.revisions.find((x) => x.n === n);
  if (!rev) throw new ReviewError(`Révision inconnue : ${n} (la revue en a ${r.revisions.length}).`);
  return rev;
}
const same = (a: Actor, b: Actor) => a.name === b.name;
const MAX_SNIPPET = 60;

/** Dernier round traité par `actor`. Sans suivi (humain dans l'interface, ancienne revue) : tout ce qui précède son dernier envoi. */
function handledCursor(r: Review, actor: Actor): number {
  const c = r.cursors?.[actor.name];
  if (c) return c.handled;
  return r.rounds.filter((x) => same(x.author, actor)).at(-1)?.id ?? 0;
}

function assertOpen(r: Review) {
  if (r.state !== "open") throw new ReviewError(`La revue #${r.id} est fermée.`, 409);
}

export function summarize(r: Review): ReviewSummary {
  const pub = r.threads.filter((t) => !t.draft);
  const counts = Object.fromEntries(THREAD_STATUSES.map((s) => [s, 0])) as Record<ThreadStatus, number>;
  for (const t of pub) counts[t.status]++;
  const blocking = pub.filter((t) => t.kind === "fix" && (t.status === "open" || t.status === "fixed")).length;
  const reviewerRounds = r.rounds.filter((x) => x.role === "reviewer");
  const rev = lastRev(r).n;
  const latest = new Map<string, Round>();
  // Comme sur GitHub, une revue « Commentaires » ne retire pas une approbation ni une demande de changements.
  for (const x of reviewerRounds) if (x.verdict !== "comment") latest.set(x.author.name, x);
  const approvedBy = [...latest.values()].filter((x) => x.verdict === "approve" && x.revision === rev).map((x) => x.author.name);
  let needsHuman: string | null = null;
  if (counts.disputed) needsHuman = `${counts.disputed} fil${counts.disputed > 1 ? "s" : ""} contesté${counts.disputed > 1 ? "s" : ""} à arbitrer`;
  else if (reviewerRounds.length >= r.maxRounds && !approvedBy.length) needsHuman = `limite de ${r.maxRounds} rounds atteinte`;
  const last = r.rounds[r.rounds.length - 1];
  return {
    id: r.id,
    title: r.title,
    base: r.base,
    head: r.head,
    author: r.author,
    state: r.state,
    revision: rev,
    round: reviewerRounds.length,
    maxRounds: r.maxRounds,
    counts,
    blocking,
    approvedBy,
    needsHuman: r.state === "open" ? needsHuman : null,
    readyForPr: approvedBy.length > 0 && blocking === 0 && counts.disputed === 0,
    updatedAt: r.updatedAt,
    lastActivity: last ? `${last.author.name} : ${last.role === "author" ? "réponse" : VERDICT_LABEL[last.verdict].toLowerCase()}` : null,
  };
}

export interface OpenInput {
  base?: string;
  head?: string;
  title?: string;
  description?: string;
  author: Actor;
  maxRounds?: number;
}

export interface ThreadInput {
  path: string;
  side?: Side;
  start: number;
  end?: number;
  kind?: Kind;
  body: string;
  suggestion?: string;
  quote?: string;
  /** Révision affichée quand le commentaire a été écrit (par défaut : la dernière). */
  revision?: number;
}

export interface ReplyInput {
  body?: string;
  action?: CommentAction;
  fixedIn?: string;
  suggestion?: string;
}

/** Ce qu'un participant n'a pas encore traité : rounds des autres et nouvelles révisions. */
export interface Inbox {
  rounds: Round[];
  revision: Revision | null;
}

export class Reviews {
  readonly root: string;
  readonly store: Store;

  constructor(cwd: string, store?: Store) {
    this.root = g.repoRoot(cwd);
    this.store = store ?? Store.forRepo(this.root);
  }

  /* ---------- revues ---------- */

  list(): Review[] {
    return this.store.list();
  }

  summaries(): ReviewSummary[] {
    return this.list().map((r) => summarize(this.sync(r.id)));
  }

  open(input: OpenInput): { review: Review; existing: boolean } {
    const head = input.head || g.currentBranch(this.root);
    if (!head) throw new ReviewError("HEAD est détaché : précisez la branche à relire (--head).");
    const base = input.base || g.defaultBase(this.root);
    if (!base) throw new ReviewError("Impossible de deviner la branche de base : précisez --base.");
    if (base === head) throw new ReviewError("La base et la branche relue sont identiques.");
    const headSha = g.revParse(this.root, head);
    if (!headSha) throw new ReviewError(`Référence inconnue : ${head}`, 404);
    const baseSha = g.revParse(this.root, base);
    if (!baseSha) throw new ReviewError(`Référence inconnue : ${base}`, 404);
    const existing = this.list().find((r) => r.state === "open" && r.head === head && r.base === base);
    if (existing) return { review: this.sync(existing.id), existing: true };
    const mb = g.mergeBase(this.root, baseSha, headSha);
    if (mb === headSha) throw new ReviewError(`${head} n'a aucun commit par rapport à ${base}.`);
    const commits = g.commitsBetween(this.root, mb, headSha);
    const title = input.title?.trim() || commits[commits.length - 1]?.subject || head;
    const maxRounds = input.maxRounds ?? 5;
    if (!Number.isInteger(maxRounds) || maxRounds < 1) throw new ReviewError("--max-rounds doit être un entier positif.");
    const now = iso();
    const review = this.store.create((id) => ({
      id,
      title,
      description: input.description?.trim() ?? "",
      base,
      head,
      author: input.author,
      state: "open",
      maxRounds,
      createdAt: now,
      updatedAt: now,
      revisions: [{ n: 1, head: headSha, base: mb, at: now }],
      threads: [],
      rounds: [],
      viewed: {},
      nextId: 1,
    }));
    return { review, existing: false };
  }

  /** Enregistre une nouvelle révision si la branche relue a bougé. */
  sync(id: number): Review {
    const r = this.store.require(id);
    if (r.state !== "open") return r;
    const headSha = g.revParse(this.root, r.head);
    if (!headSha || headSha === lastRev(r).head) return r;
    const baseSha = g.revParse(this.root, r.base);
    const mb = baseSha ? g.mergeBase(this.root, baseSha, headSha) : lastRev(r).base;
    return this.store.update(id, (rr) => {
      const l = lastRev(rr);
      if (l.head !== headSha) rr.revisions.push({ n: l.n + 1, head: headSha, base: mb, at: iso() });
      return rr;
    });
  }

  get(id: number): Review {
    try {
      return this.sync(id);
    } catch (e) {
      if (e instanceof StoreError) throw new ReviewError(e.message, 404);
      throw e;
    }
  }

  /** La revue ouverte sur une branche (pour les commandes lancées sans numéro). */
  findForBranch(branch: string | null): Review | null {
    if (!branch) return null;
    return this.list().find((r) => r.state === "open" && r.head === branch) ?? null;
  }

  update(id: number, patch: { title?: string; description?: string; maxRounds?: number }): Review {
    return this.store.update(id, (r) => {
      if (patch.title !== undefined) {
        if (!patch.title.trim()) throw new ReviewError("Le titre est vide.");
        r.title = patch.title.trim();
      }
      if (patch.description !== undefined) r.description = patch.description.trim();
      if (patch.maxRounds !== undefined) {
        if (!Number.isInteger(patch.maxRounds) || patch.maxRounds < 1) throw new ReviewError("maxRounds doit être un entier positif.");
        r.maxRounds = patch.maxRounds;
      }
      return r;
    });
  }

  setState(id: number, state: Review["state"]): Review {
    return this.store.update(id, (r) => {
      r.state = state;
      return r;
    });
  }

  /* ---------- fils et commentaires ---------- */

  addThread(id: number, actor: Actor, input: ThreadInput): Thread {
    const r = this.get(id);
    assertOpen(r);
    const rev = revisionOf(r, input.revision);
    const side: Side = input.side ?? "new";
    if (side !== "new" && side !== "old") throw new ReviewError(`Côté inconnu : ${side}`);
    const kind: Kind = input.kind ?? (input.suggestion !== undefined ? "suggest" : "fix");
    if (!KINDS.includes(kind)) throw new ReviewError(`Type inconnu : ${kind} (attendu : ${KINDS.join(", ")}).`);
    const body = (input.body ?? "").trim();
    if (!body && input.suggestion === undefined) throw new ReviewError("Le commentaire est vide.");
    const path = input.path.replace(/\\/g, "/").replace(/^\.\//, "");
    const sha = side === "new" ? rev.head : rev.base;
    const content = g.showFile(this.root, sha, path);
    if (content === null) {
      throw new ReviewError(`${path} n'existe pas ${side === "new" ? `dans ${r.head}` : `dans la base (${r.base})`}.`, 404);
    }
    const lines = g.fileLines(content);
    const start = input.start;
    const end = input.end ?? start;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > Math.max(lines.length, 1)) {
      throw new ReviewError(`Lignes invalides ${start}-${end} : ${path} a ${lines.length} lignes.`);
    }
    const now = iso();
    return this.store.update(id, (rr) => {
      const t: Thread = {
        // Les fils ont leur propre numérotation (T1, T2…), plus lisible que le compteur global.
        id: rr.threads.reduce((m, x) => Math.max(m, x.id), 0) + 1,
        path,
        side,
        start,
        end,
        revision: rev.n,
        sha,
        snippet: lines.slice(start - 1, Math.min(end, start - 1 + MAX_SNIPPET)).map((text, i) => ({ line: start + i, text })),
        kind,
        status: "open",
        draft: true,
        author: actor,
        ...(input.quote ? { quote: input.quote.slice(0, 300) } : {}),
        comments: [
          {
            id: rr.nextId++,
            author: actor,
            body,
            at: now,
            draft: true,
            ...(input.suggestion !== undefined ? { suggestion: input.suggestion } : {}),
          },
        ],
        createdAt: now,
      };
      rr.threads.push(t);
      return t;
    });
  }

  private thread(r: Review, tid: number): Thread {
    const t = r.threads.find((x) => x.id === tid);
    if (!t) throw new ReviewError(`Fil T${tid} introuvable dans la revue #${r.id}.`, 404);
    return t;
  }

  editThread(id: number, tid: number, actor: Actor, patch: { body?: string; kind?: Kind; suggestion?: string | null }): Thread {
    return this.store.update(id, (r) => {
      assertOpen(r);
      const t = this.thread(r, tid);
      if (!t.draft || !same(t.author, actor)) throw new ReviewError("Seuls vos brouillons sont modifiables.", 403);
      const c = t.comments[0]!;
      if (patch.kind !== undefined) {
        if (!KINDS.includes(patch.kind)) throw new ReviewError(`Type inconnu : ${patch.kind}`);
        t.kind = patch.kind;
      }
      if (patch.body !== undefined) c.body = patch.body.trim();
      if (patch.suggestion === null) delete c.suggestion;
      else if (patch.suggestion !== undefined) c.suggestion = patch.suggestion;
      if (!c.body && c.suggestion === undefined) throw new ReviewError("Le commentaire est vide.");
      return t;
    });
  }

  deleteThread(id: number, tid: number, actor: Actor): void {
    this.store.update(id, (r) => {
      const t = this.thread(r, tid);
      if (!t.draft || !same(t.author, actor)) throw new ReviewError("Seuls vos brouillons peuvent être supprimés.", 403);
      r.threads = r.threads.filter((x) => x.id !== tid);
    });
  }

  reply(id: number, tid: number, actor: Actor, input: ReplyInput): { thread: Thread; comment: Comment } {
    const body = (input.body ?? "").trim();
    if (!body && !input.action && input.suggestion === undefined) throw new ReviewError("La réponse est vide.");
    if (input.action === "dispute" && !body) throw new ReviewError("Expliquez pourquoi vous contestez (--body).");
    let fixedIn: string | undefined;
    if (input.action === "fixed") {
      const ref = input.fixedIn || "HEAD";
      const r0 = this.store.require(id);
      fixedIn = g.revParse(this.root, input.fixedIn ? ref : r0.head) ?? undefined;
      if (!fixedIn) throw new ReviewError(`Commit inconnu : ${ref}`);
    }
    return this.store.update(id, (r) => {
      assertOpen(r);
      const t = this.thread(r, tid);
      if (t.draft) throw new ReviewError(`Le fil T${tid} est encore un brouillon : modifiez-le plutôt.`, 409);
      const comment: Comment = {
        id: r.nextId++,
        author: actor,
        body,
        at: iso(),
        draft: true,
        ...(input.action ? { action: input.action } : {}),
        ...(fixedIn ? { fixedIn } : {}),
        ...(input.suggestion !== undefined ? { suggestion: input.suggestion } : {}),
      };
      if (input.action) comment.prevStatus = t.status;
      t.comments.push(comment);
      if (input.action === "fixed") t.status = "fixed";
      else if (input.action === "dispute") t.status = "disputed";
      else if (input.action === "resolve") t.status = "resolved";
      else if (input.action === "reopen") t.status = "open";
      return { thread: t, comment };
    });
  }

  deleteComment(id: number, tid: number, cid: number, actor: Actor): void {
    this.store.update(id, (r) => {
      const t = this.thread(r, tid);
      const i = t.comments.findIndex((c) => c.id === cid);
      const c = t.comments[i];
      if (!c || i === 0) throw new ReviewError("Commentaire introuvable.", 404);
      if (!c.draft || !same(c.author, actor)) throw new ReviewError("Seuls vos brouillons peuvent être supprimés.", 403);
      // Annule aussi le changement de statut. Si une action plus récente existe, c'est elle qui
      // hérite du statut d'avant : la supprimer à son tour ramène bien au point de départ.
      if (c.action && c.prevStatus) {
        const next = t.comments.slice(i + 1).find((x) => x.action);
        if (next) next.prevStatus = c.prevStatus;
        else t.status = c.prevStatus;
      }
      t.comments.splice(i, 1);
    });
  }

  /** Brouillons d'un participant : nouveaux fils et réponses. */
  drafts(r: Review, actor: Actor) {
    const threads = r.threads.filter((t) => t.draft && same(t.author, actor));
    const replies: { thread: Thread; comment: Comment }[] = [];
    for (const t of r.threads) {
      if (t.draft) continue;
      for (const c of t.comments) if (c.draft && same(c.author, actor)) replies.push({ thread: t, comment: c });
    }
    return { threads, replies };
  }

  private role(r: Review, actor: Actor): Round["role"] {
    return same(r.author, actor) ? "author" : "reviewer";
  }

  private defaultVerdict(r: Review, actor: Actor): Verdict {
    if (this.role(r, actor) === "author") return "comment";
    return this.drafts(r, actor).threads.some((t) => t.kind === "fix") ? "changes" : "comment";
  }

  preview(id: number, actor: Actor, verdict?: Verdict, body = ""): string {
    const r = this.get(id);
    const d = this.drafts(r, actor);
    return renderFeedback({
      review: r,
      author: actor,
      role: this.role(r, actor),
      verdict: verdict ?? this.defaultVerdict(r, actor),
      body,
      revision: lastRev(r).n,
      threads: d.threads,
      replies: d.replies,
      place: this.placer(r, lastRev(r).n),
    });
  }

  submit(id: number, actor: Actor, input: { verdict?: Verdict; body?: string } = {}): Round {
    this.get(id);
    return this.store.update(id, (r) => {
      assertOpen(r);
      const role = this.role(r, actor);
      const verdict = input.verdict ?? this.defaultVerdict(r, actor);
      if (!VERDICTS.includes(verdict)) throw new ReviewError(`Verdict inconnu : ${verdict} (attendu : ${VERDICTS.join(", ")}).`);
      if (role === "author" && verdict === "approve") throw new ReviewError("L'auteur ne peut pas approuver sa propre revue.", 403);
      const body = (input.body ?? "").trim();
      const d = this.drafts(r, actor);
      if (!d.threads.length && !d.replies.length && !body && verdict === "comment") {
        throw new ReviewError("Rien à envoyer : aucun brouillon ni message.", 409);
      }
      const now = iso();
      for (const t of d.threads) {
        t.draft = false;
        for (const c of t.comments) if (same(c.author, actor)) Object.assign(c, { draft: false, at: now });
      }
      for (const { comment } of d.replies) Object.assign(comment, { draft: false, at: now });
      const round: Round = {
        id: r.nextId++,
        author: actor,
        role,
        verdict,
        body,
        at: now,
        revision: lastRev(r).n,
        threadIds: d.threads.map((t) => t.id),
        commentRefs: d.replies.map(({ thread, comment }) => [thread.id, comment.id]),
      };
      r.rounds.push(round);
      // Seuls les rounds remis avant cet envoi sont traités ; ceux arrivés entre-temps restent à lire.
      const c = r.cursors?.[actor.name];
      if (c) c.handled = Math.max(c.handled, c.delivered);
      return round;
    });
  }

  roundFeedback(id: number, roundId: number): string {
    const r = this.get(id);
    const round = r.rounds.find((x) => x.id === roundId);
    if (!round) throw new ReviewError(`Round ${roundId} introuvable.`, 404);
    return this.feedback(r, round);
  }

  /** Message d'un round, avec les lignes de la révision où il a été envoyé. */
  feedback(r: Review, round: Round): string {
    return feedbackForRound(r, round, this.placer(r, round.revision));
  }

  /** Positions des fils dans une révision donnée (pour les messages aux agents). */
  private placer(r: Review, n: number): Placer {
    const rev = revisionOf(r, n);
    const cache = new Map<string, Map<string, FileDiff>>();
    return (t) => this.position(t, rev, [], cache);
  }

  /** Rounds des autres que `actor` n'a pas encore traités, et révision arrivée depuis sa dernière revue. */
  inbox(r: Review, actor: Actor): Inbox {
    const mine = r.rounds.filter((x) => same(x.author, actor));
    const myLast = mine[mine.length - 1];
    const handled = handledCursor(r, actor);
    const rounds = r.rounds.filter((x) => !same(x.author, actor) && x.id > handled);
    const seenRev = myLast?.revision ?? (same(r.author, actor) ? lastRev(r).n : 1);
    const rev = lastRev(r);
    return { rounds, revision: rev.n > seenRev ? rev : null };
  }

  /** Note les rounds remis à `actor` (lr wait, lr feedback) : son prochain envoi les marquera traités. */
  markDelivered(id: number, actor: Actor, rounds: Round[]): void {
    if (!rounds.length) return;
    this.store.update(id, (r) => {
      const c = ((r.cursors ??= {})[actor.name] ??= { delivered: 0, handled: handledCursor(r, actor) });
      c.delivered = Math.max(c.delivered, ...rounds.map((x) => x.id));
    });
  }

  setViewed(id: number, actor: Actor, path: string, blob: string | null): void {
    this.store.update(id, (r) => {
      const mine = (r.viewed[actor.name] ??= {});
      if (blob) mine[path] = blob;
      else delete mine[path];
    });
  }

  /* ---------- vues ---------- */

  fileLines(id: number, path: string, side: Side, revision?: number): string[] {
    const r = this.get(id);
    const rev = revisionOf(r, revision);
    const content = g.showFile(this.root, side === "new" ? rev.head : rev.base, path);
    if (content === null) throw new ReviewError(`${path} introuvable.`, 404);
    return g.fileLines(content);
  }

  currentDiff(r: Review): FileDiff[] {
    const rev = lastRev(r);
    return parseDiff(g.diff(this.root, rev.base, rev.head));
  }

  view(id: number, me: Actor): ReviewView {
    const r = this.get(id);
    const rev = lastRev(r);
    const files = this.currentDiff(r);
    const counts = g.blobLineCounts(
      this.root,
      files.flatMap((f) => [f.newBlob, f.oldBlob]).filter((b): b is string => !!b),
    );

    const mine = r.rounds.filter((x) => same(x.author, me));
    const myLast = mine[mine.length - 1];
    let since: ReviewView["since"] = null;
    let inter = new Map<string, Hunk[]>();
    if (myLast && myLast.revision < rev.n) {
      const from = r.revisions[myLast.revision - 1]!.head;
      inter = hunksByPath(g.diff(this.root, from, rev.head, { context: 0 }));
      since = { revision: myLast.revision, commits: g.countCommits(this.root, from, rev.head) ?? 0 };
    }
    const viewed = r.viewed[me.name] ?? {};
    const fileViews: FileView[] = files.map((f) => {
      const fresh: number[] = [];
      for (const h of inter.get(f.path) ?? []) for (let n = h.newStart; n < h.newStart + h.newCount; n++) fresh.push(n);
      const blob = f.newBlob ?? f.oldBlob;
      return {
        ...f,
        generated: isGenerated(f.path),
        lineCount: f.newBlob ? (counts.get(f.newBlob) ?? 0) : 0,
        oldLineCount: f.oldBlob ? (counts.get(f.oldBlob) ?? 0) : 0,
        viewed: !!blob && viewed[f.path] === blob,
        fresh,
        hasFresh: inter.has(f.path),
      };
    });

    const cache = new Map<string, Map<string, FileDiff>>();
    const threads: ThreadView[] = r.threads
      .filter((t) => !t.draft || same(t.author, me))
      .map((t) => ({
        ...t,
        comments: t.comments.filter((c) => !c.draft || same(c.author, me)),
        pos: this.position(t, rev, files, cache),
      }));

    const { threads: _t, viewed: _v, nextId: _n, ...review } = r;
    const d = this.drafts(r, me);
    return {
      me,
      review,
      summary: summarize(r),
      files: fileViews,
      threads,
      commits: g.commitsBetween(this.root, rev.base, rev.head),
      since,
      drafts: d.threads.length + d.replies.length,
    };
  }

  /** Position d'un fil dans la révision courante. */
  position(t: Thread, rev: Revision, files: FileDiff[], cache = new Map<string, Map<string, FileDiff>>()): ThreadPosition {
    const target = t.side === "new" ? rev.head : rev.base;
    const inDiff = (path: string) =>
      files.some((f) => (t.side === "new" ? f.path === path && f.status !== "deleted" : f.oldPath === path && f.status !== "added"));
    if (t.sha === target) return { side: t.side, path: t.path, start: t.start, end: t.end, outdated: false, missing: !inDiff(t.path) };
    const key = `${t.sha}..${target}`;
    let changes = cache.get(key);
    if (!changes) {
      changes = new Map(parseDiff(g.diff(this.root, t.sha, target, { context: 0 })).map((f) => [f.oldPath, f]));
      cache.set(key, changes);
    }
    // Le fichier a pu être renommé entre l'ancrage du fil et la révision courante.
    const change = changes.get(t.path);
    const path = change && change.status !== "deleted" ? change.path : t.path;
    const m = mapRange(change?.hunks ?? [], t.start, t.end);
    return { side: t.side, path, start: m.start, end: m.end, outdated: m.outdated, missing: !inDiff(path) };
  }
}
