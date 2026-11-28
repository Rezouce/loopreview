import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { hunksByPath, parseDiff } from "./diff.ts";
import { attentionPoints } from "./attention.ts";
import { feedbackForRound, renderFeedback, VERDICT_LABEL, type Placer } from "./feedback.ts";
import { isGenerated } from "./generated.ts";
import { groupFiles } from "./grouping.ts";
import * as g from "./git.ts";
import { mapRange } from "./linemap.ts";
import {
  componentsTouched, formatIssues, mapLineRefs, mapSymbols, MEDIA_ID, targetExists, toTarget, validateManifest, type ManifestIssue, type ValidationResult,
} from "./manifest.ts";
import { importMedia, inspectMedia, isStoredMedia, pruneMedia, referencedMedia, storeImage } from "./media.ts";
import { imageRefs } from "./mediaref.ts";
import type {
  Actor, ArchitectureState, Comment, CommentAction, FileDiff, FileView, Hunk, Kind, Manifest, ManifestVersion, ManifestView,
  ParticipantView, Review, ReviewSummary, ReviewView, Revision, Round, RoundScope, Side, Thread, ThreadPosition, ThreadStatus, ThreadTarget,
  ThreadView, Uid, Verdict,
} from "./model.ts";
import { INPUT_KINDS, ROUND_SCOPES, THREAD_STATUSES, VERDICTS } from "./model.ts";
import {
  actorKey, alreadyApprovedText, approvalRefusal, blockingCount, byRemovedReviewer, DEFAULT_MAX_ROUNDS, decide, displayName, humanVerdict, ownerOf, pendingReviewers, publications, publishedRevision, reviewerInfos, reviewersOf, sameActor, toVerifyThreads,
} from "./approval.ts";
import { Store, StoreError } from "./store.ts";
import {
  addDraftReply, addDraftThread, blankReview, newUid, removeDraftComment, writeRound, type ThreadAnchor,
} from "./rounds.ts";
import { defaultVerdict, draftsOf } from "./turn.ts";

export class ReviewError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export class ManifestError extends ReviewError {
  constructor(readonly errors: ManifestIssue[]) {
    super(`Invalid manifest (${errors.length} error${errors.length > 1 ? "s" : ""}):\n${formatIssues(errors)}`, 400);
  }
}

const iso = () => new Date().toISOString();
const lastRev = (r: Review): Revision => r.revisions[r.revisions.length - 1]!;
function revisionOf(r: Review, n: number | undefined): Revision {
  if (n === undefined) return lastRev(r);
  const rev = r.revisions.find((x) => x.n === n);
  if (!rev) throw new ReviewError(`Unknown revision: ${n} (the review has ${r.revisions.length}).`);
  return rev;
}
const same = sameActor;
const MAX_SNIPPET = 60;

const metaOf = (r: Review) => JSON.stringify([r.title, r.description, r.state, r.maxRounds, !!r.autoApprove]);
function touchMeta(r: Review, before: string) {
  if (metaOf(r) !== before) r.metaAt = iso();
}

function checkScope(scope: unknown): RoundScope | undefined {
  if (scope === undefined || scope === null || scope === "") return undefined;
  if (!ROUND_SCOPES.includes(scope as RoundScope)) throw new ReviewError(`Unknown scope: ${scope} (expected: ${ROUND_SCOPES.join(", ")}).`);
  return scope as RoundScope;
}

function assertOpen(r: Review) {
  if (r.state !== "open") throw new ReviewError(`Review #${r.id} is closed.`, 409);
}

const currentManifest = (r: Review): ManifestVersion | null => r.manifests?.at(-1) ?? null;

function architectureState(r: Review): ArchitectureState {
  const arch = r.rounds.filter((x) => x.scope === "architecture");
  const request = arch.findLastIndex((x) => x.role === "author");
  const latest = new Map<string, { verdict: Verdict; name: string }>();
  arch.forEach((x, i) => {
    if (x.role === "reviewer" && x.verdict !== "comment" && i > request) latest.set(actorKey(x.author), { verdict: x.verdict, name: displayName(r, x.author) });
  });
  const by = (v: Verdict) => [...latest.values()].filter((x) => x.verdict === v).map((x) => x.name);
  if (by("changes").length) return { state: "changes", by: by("changes") };
  if (by("approve").length) return { state: "approved", by: by("approve") };
  return { state: request >= 0 ? "requested" : "none", by: [] };
}

function roundActivity(r: Review, x: Round): string {
  const who = displayName(r, x.author);
  if (x.scope === "architecture") {
    return `${who}: ${x.role === "author" ? "architecture review request" : `architecture, ${VERDICT_LABEL[x.verdict].toLowerCase()}`}`;
  }
  return `${who}: ${x.role === "author" ? "reply" : VERDICT_LABEL[x.verdict].toLowerCase()}`;
}

const unpublishedRevisions = (r: Review) => Math.max(0, lastRev(r).n - publishedRevision(r));

export function summarize(
  r: Review,
  git: {
    branchMissing?: boolean;
    unpublishedCommits?: number;
    publishedHeadLost?: boolean;
    branchBehind?: boolean;
    ownerUnreachable?: { at: string; error: string } | null;
  } = {},
): ReviewSummary {
  const pub = r.threads.filter((t) => !t.draft);
  const counts = Object.fromEntries(THREAD_STATUSES.map((s) => [s, 0])) as Record<ThreadStatus, number>;
  for (const t of pub) counts[t.status]++;
  const blocking = blockingCount(r);
  const toVerify = toVerifyThreads(r).length;
  const unpublished = git.unpublishedCommits ?? unpublishedRevisions(r);
  const headLost = git.publishedHeadLost ?? false;
  const d = decide(r, { blocking, disputed: counts.disputed, unpublished, headLost, toVerify });
  const owner = ownerOf(r);
  const last = r.rounds[r.rounds.length - 1];
  return {
    id: r.id,
    uid: r.uid,
    title: r.title,
    base: r.base,
    head: r.head,
    author: r.author,
    state: r.state,
    revision: lastRev(r).n,
    published: publishedRevision(r),
    unpublishedCommits: unpublished,
    publishedHeadLost: headLost,
    branchBehind: git.branchBehind ?? false,
    round: publications(r).length,
    maxRounds: r.maxRounds,
    counts,
    blocking,
    toVerify,
    approvedBy: d.approvedBy,
    humanApprover: d.humanApprover,
    createPrWhenReady: d.createPrWhenReady,
    needsHuman: d.needsHuman,
    readyForPr: d.ready,
    awaitingUser: d.reasons.length > 0 && d.reasons.every((x) => x.code === "user"),
    autoApprove: !!r.autoApprove,
    pr: r.pr ?? null,
    notReady: d.notReady,
    notReadyReasons: d.reasons,
    owner: owner ? { pid: owner.pid, name: owner.name } : null,
    ownerUnreachable: git.ownerUnreachable ?? null,
    reviewers: d.reviewers,
    architecture: architectureState(r),
    updatedAt: r.updatedAt,
    lastActivity: last ? roundActivity(r, last) : null,
    branchMissing: git.branchMissing ?? false,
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
  path?: string;
  side?: Side;
  start?: number;
  end?: number;
  kind?: Kind;
  body: string;
  suggestion?: string;
  quote?: string;
  revision?: number;
  target?: ThreadTarget;
}

export interface SubmitInput {
  verdict?: Verdict;
  body?: string;
  scope?: RoundScope;
  /** The human's approve only: create the PR once the review is ready. */
  createPrWhenReady?: boolean;
}

export interface DescribeResult {
  version: ManifestVersion;
  warnings: ManifestIssue[];
}

export interface ReplyInput {
  body?: string;
  action?: CommentAction;
  fixedIn?: string;
  suggestion?: string;
}

export type { ThreadAnchor };

const humanApprover = (r: Review) => {
  const h = humanVerdict(r);
  return h?.verdict === "approve" ? h.name : null;
};

export class Reviews {
  readonly root: string;
  readonly commonDir: string;
  readonly store: Store;

  constructor(cwd: string, store?: Store) {
    const dirs = g.repoDirs(cwd);
    this.root = dirs.root;
    this.commonDir = dirs.common;
    this.store = store ?? Store.inGitDir(dirs.common);
  }

  list(): Review[] {
    return this.store.list();
  }

  summaries(): ReviewSummary[] {
    return this.list().map((r) => {
      let s = r;
      try {
        s = this.sync(r.id);
      } catch {}
      return this.summary(s);
    });
  }

  summary(r: Review): ReviewSummary {
    const branch = r.state === "open" ? g.revParse(this.root, r.head) : null;
    const to = branch ?? lastRev(r).head;
    const head = this.publishedHeadState(r, to);
    return summarize(r, {
      branchMissing: r.state === "open" && !branch,
      unpublishedCommits: this.unpublishedCommits(r, to),
      publishedHeadLost: head === "diverged",
      branchBehind: head === "behind",
      ownerUnreachable: this.ownerUnreachable(r),
    });
  }

  ownerUnreachable(r: Review): { at: string; error: string } | null {
    const owner = ownerOf(r);
    if (!owner) return null;
    const d = Object.values(this.store.readLocal().keys).find((k) => k.review === r.uid && k.pid === owner.pid)?.delivery;
    return d?.lastError ? { at: d.lastErrorAt ?? "", error: d.lastError } : null;
  }

  private branchHead(r: Review): string {
    return (r.state === "open" ? g.revParse(this.root, r.head) : null) ?? lastRev(r).head;
  }

  publishedHeadState(r: Review, to = this.branchHead(r)): "same" | "ahead" | "behind" | "diverged" | "unknown" {
    const from = revisionOf(r, publishedRevision(r)).head;
    if (from === to) return "same";
    if (!g.hasCommit(this.root, from) || !g.hasCommit(this.root, to)) return "unknown";
    if (g.isAncestor(this.root, from, to)) return "ahead";
    return g.isAncestor(this.root, to, from) ? "behind" : "diverged";
  }

  unpublishedCommits(r: Review, to = this.branchHead(r)): number {
    const from = revisionOf(r, publishedRevision(r)).head;
    if (from === to) return 0;
    const n = g.hasCommit(this.root, from) && g.hasCommit(this.root, to) ? g.countCommits(this.root, from, to) : null;
    return n ?? Math.max(1, lastRev(r).n - publishedRevision(r));
  }

  resolveId(ref: string): number {
    const s = ref.trim().replace(/^#/, "");
    if (/^\d+$/.test(s) && this.store.get(Number(s))) return Number(s);
    if (/^[a-z2-7]{4,10}$/i.test(s)) {
      const found = this.store.findByUid(s.toLowerCase());
      if (found.length === 1) return found[0]!.id;
      if (found.length > 1) throw new ReviewError(`Ambiguous uid prefix: ${s} (${found.map((r) => `#${r.id} ${r.uid}`).join(", ")}).`);
    }
    if (/^\d+$/.test(s)) return Number(s);
    throw new ReviewError(`Review not found: ${ref} (expected: a number, a uid or a uid prefix of at least 4 characters).`, 404);
  }

  open(input: OpenInput): { review: Review; existing: boolean } {
    const head = input.head || g.currentBranch(this.root);
    if (!head) throw new ReviewError("HEAD is detached: specify the branch to review (--head).");
    const base = input.base || g.defaultBase(this.root);
    if (!base) throw new ReviewError("Cannot guess the base branch: specify --base.");
    if (base === head) throw new ReviewError("The base and the reviewed branch are the same.");
    const headSha = g.revParse(this.root, head);
    if (!headSha) throw new ReviewError(`Unknown ref: ${head}`, 404);
    const baseSha = g.revParse(this.root, base);
    if (!baseSha) throw new ReviewError(`Unknown ref: ${base}`, 404);
    const existing = this.list().find((r) => r.state === "open" && r.head === head && r.base === base);
    if (existing) return { review: this.sync(existing.id), existing: true };
    const mb = g.mergeBase(this.root, baseSha, headSha);
    const commits = g.commitsBetween(this.root, mb, headSha);
    const title = input.title?.trim() || commits[commits.length - 1]?.subject || head;
    const maxRounds = input.maxRounds ?? DEFAULT_MAX_ROUNDS;
    if (!Number.isInteger(maxRounds) || maxRounds < 1) throw new ReviewError("--max-rounds must be a positive integer.");
    const now = iso();
    const review = this.store.create((id) =>
      blankReview({
        id,
        uid: newUid(),
        title,
        description: input.description?.trim() ?? "",
        base,
        head,
        author: input.author,
        state: "open",
        maxRounds,
        createdAt: now,
        updatedAt: now,
        metaAt: now,
        shared: { head, base },
        revisions: [{ n: 1, head: headSha, base: mb, at: now }],
      }),
    );
    return { review, existing: false };
  }

  create(input: { base: string; head: string; title: string; description: string; author: Actor }, init: (r: Review) => void): Review {
    const headSha = g.revParse(this.root, input.head);
    const baseSha = g.revParse(this.root, input.base);
    if (!headSha) throw new ReviewError(`Unknown ref: ${input.head}`, 404);
    if (!baseSha) throw new ReviewError(`Unknown ref: ${input.base}`, 404);
    const mb = g.mergeBase(this.root, baseSha, headSha);
    const now = iso();
    return this.store.create((id) => {
      const r = blankReview({
        id,
        uid: newUid(),
        title: input.title,
        description: input.description,
        base: input.base,
        head: input.head,
        author: input.author,
        state: "open",
        maxRounds: DEFAULT_MAX_ROUNDS,
        createdAt: now,
        updatedAt: now,
        metaAt: now,
        shared: { head: input.head, base: input.base },
        revisions: [{ n: 1, head: headSha, base: mb, at: now }],
      });
      init(r);
      return r;
    });
  }

  sync(id: number): Review {
    let r = this.store.require(id);
    if (r.state !== "open") return r;
    let headSha = g.revParse(this.root, r.head);
    if (!headSha) {
      const lastHead = lastRev(r).head;
      const baseSha = g.revParse(this.root, r.base);
      if (!baseSha || g.isAncestor(this.root, lastHead, baseSha)) return r;
      const taken = new Set(this.list().filter((x) => x.id !== r.id && x.state === "open").map((x) => x.head));
      const defaultBase = g.defaultBase(this.root);
      const found = g.branchesContaining(this.root, lastHead).filter((b) => b !== r.base && b !== defaultBase && !taken.has(b));
      if (found.length !== 1) return r;
      const branch = found[0]!;
      r = this.store.update(id, (rr) => {
        rr.head = branch;
        return rr;
      });
      headSha = g.revParse(this.root, branch);
      if (!headSha) return r;
    }
    const last = lastRev(r).head;
    if (headSha === last) return r;
    if (!g.hasCommit(this.root, last)) return r;
    if (g.isAncestor(this.root, headSha, last) && !this.abandoned(r, headSha)) return r;
    const baseSha = g.revParse(this.root, r.base);
    const mb = baseSha ? g.mergeBase(this.root, baseSha, headSha) : lastRev(r).base;
    return this.store.update(id, (rr) => {
      const l = lastRev(rr);
      if (l.head !== headSha) rr.revisions.push({ n: l.n + 1, head: headSha, base: mb, at: iso() });
      return rr;
    });
  }

  private abandoned(r: Review, headSha: string): boolean {
    const published = publishedRevision(r);
    if (lastRev(r).n <= published) return false;
    const publishedHead = revisionOf(r, published).head;
    if (!g.hasCommit(this.root, publishedHead) || !g.isAncestor(this.root, publishedHead, headSha)) return false;
    const last = lastRev(r).head;
    const log = g.reflog(this.root, `refs/heads/${r.head}`);
    if (log.length) return log.includes(last);
    return !g.refsContaining(this.root, last, ["refs/heads", "refs/remotes"]).length;
  }

  recordHead(id: number, headSha: string): Review {
    const r = this.sync(id);
    if (lastRev(r).head === headSha) return r;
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

  update(id: number, patch: { title?: string; description?: string; maxRounds?: number }): Review {
    return this.store.update(id, (r) => {
      const before = metaOf(r);
      if (patch.title !== undefined) {
        if (!patch.title.trim()) throw new ReviewError("The title is empty.");
        r.title = patch.title.trim();
      }
      if (patch.description !== undefined) r.description = patch.description.trim();
      if (patch.maxRounds !== undefined) {
        if (!Number.isInteger(patch.maxRounds) || patch.maxRounds < 1) throw new ReviewError("maxRounds must be a positive integer.");
        if (patch.maxRounds < r.maxRounds) throw new ReviewError(`The round limit never goes down: it is ${r.maxRounds}, enter ${r.maxRounds} or more.`);
        r.maxRounds = patch.maxRounds;
      }
      touchMeta(r, before);
      return r;
    });
  }

  /** Raises the round limit for the reviewers kept; the other reviewers still reviewing without approving leave the review. */
  raiseRounds(id: number, maxRounds: number, keep: Uid[]): { review: Review; removed: Uid[] } {
    const removed: Uid[] = [];
    const review = this.store.update(id, (r) => {
      assertOpen(r);
      if (!Number.isInteger(maxRounds) || maxRounds <= r.maxRounds) throw new ReviewError(`The new round limit must be an integer above ${r.maxRounds}.`);
      const pending = pendingReviewers(reviewerInfos(r));
      const unknown = keep.filter((pid) => !pending.some((x) => x.pid === pid));
      if (unknown.length) throw new ReviewError("Some of these reviewers no longer wait for a review (approved, stopped or relaunched): reload the page.", 409);
      if (pending.length && !keep.length) throw new ReviewError("Keep at least one reviewer, or relaunch the reviewers instead.");
      const before = metaOf(r);
      r.maxRounds = maxRounds;
      const now = iso();
      for (const p of reviewersOf(r)) {
        if (!pending.some((x) => x.pid === p.pid) || keep.includes(p.pid)) continue;
        p.stopped = { at: now, reason: "removed" };
        removed.push(p.pid);
      }
      touchMeta(r, before);
      return r;
    });
    return { review, removed };
  }

  setAutoApprove(id: number, on: boolean): Review {
    return this.store.update(id, (r) => {
      const before = metaOf(r);
      if (on) r.autoApprove = true;
      else delete r.autoApprove;
      touchMeta(r, before);
      return r;
    });
  }

  /** Records the pull request created from the review. */
  setPr(id: number, url: string): Review {
    return this.store.update(id, (r) => {
      r.pr = { url, at: iso() };
      return r;
    });
  }

  setState(id: number, state: Review["state"]): Review {
    return this.store.update(id, (r) => {
      const before = metaOf(r);
      r.state = state;
      touchMeta(r, before);
      return r;
    });
  }

  link(id: number, branch: string): Review {
    const name = branch.trim();
    if (!name || name.startsWith("-") || !g.readRef(this.root, `refs/heads/${name}`)) throw new ReviewError(`Unknown local branch: ${branch}`, 404);
    const r0 = this.get(id);
    if (name === r0.base) throw new ReviewError("The base and the reviewed branch are the same.");
    const other = this.list().find((x) => x.id !== id && x.state === "open" && x.head === name);
    if (other) throw new ReviewError(`${name} is already tracked by review #${other.id} (uid ${other.uid}).`, 409);
    this.store.update(id, (r) => {
      r.head = name;
    });
    return this.sync(id);
  }

  linkCandidates(id: number): { name: string; contains: boolean; takenBy: number | null }[] {
    const r = this.store.require(id);
    const containing = new Set(g.branchesContaining(this.root, revisionOf(r, publishedRevision(r)).head));
    const taken = new Map(this.list().filter((x) => x.id !== id && x.state === "open").map((x) => [x.head, x.id]));
    return g
      .branches(this.root)
      .filter((b) => b.name !== r.base)
      .map((b) => ({ name: b.name, contains: containing.has(b.name), takenBy: taken.get(b.name) ?? null }))
      .sort((a, b) => Number(b.contains) - Number(a.contains));
  }

  approve(id: number, actor: Actor, publication: Uid, body = "", createPrWhenReady = false): Round {
    if (actor.agent || actor.pid) throw new ReviewError("Approving is reserved for the human, from the UI.", 403);
    this.get(id);
    return this.submit(id, actor, { verdict: "approve", body, createPrWhenReady }, (r) => {
      const pubs = publications(r);
      const seen = pubs.findIndex((x) => x.uid === publication);
      const d = this.drafts(r, actor);
      const refused = approvalRefusal({
        id: r.id,
        publications: pubs.length,
        seen: seen < 0 ? null : seen + 1,
        architecture: pubs.at(-1)?.scope === "architecture",
        approver: humanApprover(r),
        me: actor.name,
        drafts: d.threads.length + d.replies.length,
      });
      if (refused) throw new ReviewError(refused.text, 409);
    });
  }

  relaunch(id: number): Review {
    this.get(id);
    return this.store.update(id, (r) => {
      assertOpen(r);
      if (!ownerOf(r)) throw new ReviewError(`Review #${r.id} has no owner (created from the UI): nobody to ask for new reviewers.`, 409);
      const now = iso();
      r.relaunchedAt = now;
      for (const p of reviewersOf(r)) p.stopped ??= { at: now, reason: "relaunched" };
      return r;
    });
  }

  participantViews(r: Review): ParticipantView[] {
    const infos = new Map(reviewerInfos(r).map((x) => [x.pid, x]));
    const keys = new Map(
      Object.values(this.store.readLocal().keys)
        .filter((k) => k.review === r.uid)
        .map((k) => [k.pid, k]),
    );
    const rank = (role: string) => (role === "owner" ? 0 : 1);
    return [...(r.participants ?? [])]
      .sort((a, b) => rank(a.role) - rank(b.role))
      .map((p) => {
        const k = keys.get(p.pid);
        const info = infos.get(p.pid);
        const d = k?.delivery;
        return {
          pid: p.pid,
          role: p.role,
          name: p.name,
          joinedAt: p.joinedAt,
          state: p.stopped?.reason ?? "active",
          stoppedAt: p.stopped?.at ?? null,
          counted: info?.counted ?? true,
          verdict: info?.verdict ?? null,
          rounds: info?.rounds ?? 0,
          mission: p.role === "reviewer" ? (p.mission ?? null) : null,
          here: !!k,
          relayed: k?.notify.kind === "owner",
          lastError: d?.lastError ? { at: d.lastErrorAt ?? "", error: d.lastError } : null,
        };
      });
  }

  describe(id: number, actor: Actor, input: unknown, baseDir: string): DescribeResult {
    const r = this.get(id);
    assertOpen(r);
    const rev = lastRev(r);
    const { manifest, errors, warnings } = this.checkManifest(rev.head, input, baseDir, this.store.mediaDir(id));
    if (!manifest) throw new ManifestError(errors);
    const data = importMedia(manifest, baseDir, this.store.mediaDir(id));
    const version = this.store.update(id, (rr) => {
      const v: ManifestVersion = { n: rr.manifests.length + 1, uid: newUid(), revision: rev.n, at: iso(), author: actor, data };
      rr.manifests.push(v);
      return v;
    });
    return { version, warnings };
  }

  checkManifest(head: string, input: unknown, baseDir: string, mediaDir: string | null): ValidationResult & { warnings: ManifestIssue[] } {
    const warnings: ManifestIssue[] = [];
    const counts = new Map<string, number | null>();
    const res = validateManifest(input, {
      lineCount: (path) => {
        if (!counts.has(path)) {
          const content = g.showFile(this.root, head, path);
          counts.set(path, content === null ? null : g.fileLines(content).length);
        }
        return counts.get(path)!;
      },
      media: (ref, path) => {
        if (mediaDir && isStoredMedia(ref, mediaDir)) return null;
        const m = inspectMedia(resolve(baseDir, ref));
        if (m.warning) warnings.push({ path, message: m.warning });
        return m.error ?? null;
      },
    });
    return { ...res, warnings };
  }

  manifest(id: number): ManifestVersion | null {
    return currentManifest(this.get(id));
  }

  mediaFile(id: number, mediaId: string): string {
    if (!MEDIA_ID.test(mediaId)) throw new ReviewError(`Invalid media id: ${mediaId.slice(0, 80)}`, 400);
    this.get(id);
    const file = join(this.store.mediaDir(id), mediaId);
    if (!existsSync(file)) throw new ReviewError(`Media ${mediaId} not found.`, 404);
    return file;
  }

  addImage(id: number, content: Buffer): string {
    assertOpen(this.get(id));
    const res = storeImage(content, this.store.mediaDir(id));
    if (!res.id) throw new ReviewError(res.error!, res.error!.includes("10 MB") ? 413 : 400);
    this.pruneImages(id);
    return res.id;
  }

  pruneImages(id: number, removed: Iterable<string> = []): string[] {
    return pruneMedia(this.store.mediaDir(id), referencedMedia(this.store.require(id)), removed);
  }

  /** Deletes, in every review, the media files nothing refers to and that are over a day old. */
  pruneAllImages(): number {
    let n = 0;
    for (const r of this.store.list()) n += pruneMedia(this.store.mediaDir(r.id), referencedMedia(r)).length;
    return n;
  }

  mediaPath(r: Pick<Review, "id">) {
    return (mediaId: string) => join(this.store.mediaDir(r.id), mediaId);
  }

  addThread(id: number, actor: Actor, input: ThreadInput): Thread {
    const r = this.get(id);
    assertOpen(r);
    const kind: Kind = input.kind ?? (input.suggestion !== undefined ? "suggest" : "fix");
    if (!INPUT_KINDS.includes(kind)) throw new ReviewError(`Unknown kind: ${kind} (expected: ${INPUT_KINDS.join(", ")}).`);
    const body = (input.body ?? "").trim();
    if (!body && input.suggestion === undefined) throw new ReviewError("The comment is empty.");
    const anchor = input.target !== undefined && input.target !== null ? this.targetAnchor(r, input) : this.lineAnchor(r, input);
    const thread = { anchor, kind, body, ...(input.suggestion !== undefined ? { suggestion: input.suggestion } : {}), ...(input.quote ? { quote: input.quote } : {}) };
    return this.store.update(id, (rr) => addDraftThread(rr, actor, thread));
  }

  lineAnchor(r: Review, input: ThreadInput): ThreadAnchor {
    const rev = revisionOf(r, input.revision);
    const side: Side = input.side ?? "new";
    if (side !== "new" && side !== "old") throw new ReviewError(`Unknown side: ${side}`);
    if (!input.path) throw new ReviewError("Missing file path.");
    const path = input.path.replace(/\\/g, "/").replace(/^\.\//, "");
    const sha = side === "new" ? rev.head : rev.base;
    const content = g.showFile(this.root, sha, path);
    if (content === null) {
      throw new ReviewError(`${path} does not exist ${side === "new" ? `in ${r.head}` : `in the base (${r.base})`}.`, 404);
    }
    const lines = g.fileLines(content);
    const start = input.start ?? NaN;
    const end = input.end ?? start;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > Math.max(lines.length, 1)) {
      throw new ReviewError(`Invalid lines ${start}-${end}: ${path} has ${lines.length} lines.`);
    }
    const snippet = lines.slice(start - 1, Math.min(end, start - 1 + MAX_SNIPPET)).map((text, i) => ({ line: start + i, text }));
    return { path, side, start, end, revision: rev.n, sha, snippet };
  }

  targetAnchor(r: Review, input: ThreadInput, m: ManifestVersion | null = currentManifest(r), revision = lastRev(r).n): ThreadAnchor {
    const target = toTarget(input.target);
    if (!target) throw new ReviewError(`Invalid target: ${JSON.stringify(input.target)}.`);
    const on = target.type === "review" ? "the whole review" : "the manifest";
    if (input.suggestion !== undefined) throw new ReviewError(`A thread on ${on} cannot suggest code.`);
    if (input.quote) throw new ReviewError(`A thread on ${on} does not quote code.`);
    if (target.type === "review") return { path: "", side: "new", start: 0, end: 0, revision, sha: "", snippet: [], target };
    if (!m) throw new ReviewError(`Review #${r.id} has no manifest: nothing to target (the owner publishes it with lr publish).`, 404);
    const which = m === currentManifest(r) ? "in the current manifest" : "in the reviewed manifest";
    if (!targetExists(m.data, target)) throw new ReviewError(`Target missing ${which} (version ${m.n}): ${JSON.stringify(target)}.`, 404);
    if (target.type === "attention") target.text = m.data.attention![target.index]!.text;
    return { path: "", side: "new", start: 0, end: 0, revision, sha: "", snippet: [], target };
  }

  private thread(r: Review, tid: number): Thread {
    const t = r.threads.find((x) => x.id === tid);
    if (!t) throw new ReviewError(`Thread T${tid} not found in review #${r.id}.`, 404);
    return t;
  }

  editThread(id: number, tid: number, actor: Actor, patch: { body?: string; kind?: Kind; suggestion?: string | null }): Thread {
    let before: string[] = [];
    const out = this.store.update(id, (r) => {
      assertOpen(r);
      const t = this.thread(r, tid);
      if (!t.draft || !same(t.author, actor)) throw new ReviewError("Only your drafts can be edited.", 403);
      const c = t.comments[0]!;
      if (patch.kind !== undefined) {
        if (!INPUT_KINDS.includes(patch.kind)) throw new ReviewError(`Unknown kind: ${patch.kind} (expected: ${INPUT_KINDS.join(", ")}).`);
        t.kind = patch.kind;
      }
      before = imageRefs(c.body);
      if (patch.body !== undefined) c.body = patch.body.trim();
      if (patch.suggestion === null) delete c.suggestion;
      else if (patch.suggestion !== undefined) c.suggestion = patch.suggestion;
      if (!c.body && c.suggestion === undefined) throw new ReviewError("The comment is empty.");
      return t;
    });
    this.pruneImages(id, before);
    return out;
  }

  deleteThread(id: number, tid: number, actor: Actor): void {
    const before = this.store.update(id, (r) => {
      const t = this.thread(r, tid);
      if (!t.draft || !same(t.author, actor)) throw new ReviewError("Only your drafts can be deleted.", 403);
      r.threads = r.threads.filter((x) => x.id !== tid);
      return t.comments.flatMap((c) => imageRefs(c.body));
    });
    this.pruneImages(id, before);
  }

  reply(id: number, tid: number, actor: Actor, input: ReplyInput): { thread: Thread; comment: Comment } {
    const body = (input.body ?? "").trim();
    if (!body && !input.action && input.suggestion === undefined) throw new ReviewError("The reply is empty.");
    if (input.action === "dispute" && !body) throw new ReviewError("Explain why you dispute it (--body).");
    let fixedIn: string | undefined;
    if (input.action === "fixed") {
      const ref = input.fixedIn || "HEAD";
      const r0 = this.store.require(id);
      fixedIn = g.revParse(this.root, input.fixedIn ? ref : r0.head) ?? undefined;
      if (!fixedIn) throw new ReviewError(`Unknown commit: ${ref}`);
    }
    return this.store.update(id, (r) => {
      assertOpen(r);
      const t = this.thread(r, tid);
      if (t.draft) throw new ReviewError(`Thread T${tid} is still a draft: edit it instead.`, 409);
      return addDraftReply(r, t.id, actor, {
        body,
        ...(input.action ? { action: input.action } : {}),
        ...(fixedIn ? { fixedIn } : {}),
        ...(input.suggestion !== undefined ? { suggestion: input.suggestion } : {}),
      });
    });
  }

  deleteComment(id: number, tid: number, cid: number, actor: Actor): void {
    const before = this.store.update(id, (r) => {
      const t = this.thread(r, tid);
      const i = t.comments.findIndex((c) => c.id === cid);
      const c = t.comments[i];
      if (!c || i === 0) throw new ReviewError("Comment not found.", 404);
      if (!c.draft || !same(c.author, actor)) throw new ReviewError("Only your drafts can be deleted.", 403);
      removeDraftComment(t, cid);
      return imageRefs(c.body);
    });
    this.pruneImages(id, before);
  }

  drafts(r: Review, actor: Actor) {
    return draftsOf(r.threads, actor);
  }

  private role(r: Review, actor: Actor): Round["role"] {
    return same(r.author, actor) ? "author" : "reviewer";
  }

  private verdictFor(r: Review, actor: Actor): Verdict {
    if (this.role(r, actor) === "author") return "comment";
    return defaultVerdict(this.drafts(r, actor));
  }

  preview(id: number, actor: Actor, verdict?: Verdict, body = "", scope?: RoundScope): string {
    const r = this.get(id);
    const d = this.drafts(r, actor);
    return renderFeedback({
      review: r,
      author: actor,
      role: this.role(r, actor),
      verdict: verdict ?? this.verdictFor(r, actor),
      body,
      revision: lastRev(r).n,
      threads: d.threads,
      replies: d.replies,
      place: this.placer(r, lastRev(r).n),
      mediaPath: this.mediaPath(r),
      scope: checkScope(scope),
      manifest: currentManifest(r)?.data ?? null,
    });
  }

  submit(id: number, actor: Actor, input: SubmitInput = {}, check?: (r: Review) => void): Round {
    this.get(id);
    const scope = checkScope(input.scope);
    return this.store.update(id, (r) => {
      assertOpen(r);
      check?.(r);
      const role = this.role(r, actor);
      const verdict = input.verdict ?? this.verdictFor(r, actor);
      if (!VERDICTS.includes(verdict)) throw new ReviewError(`Unknown verdict: ${verdict} (expected: ${VERDICTS.join(", ")}).`);
      if (role === "author" && verdict === "approve") throw new ReviewError("You cannot approve your own review.", 403);
      const body = (input.body ?? "").trim();
      const d = draftsOf(r.threads, actor);
      const approver = humanApprover(r);
      const human = role === "reviewer" && !actor.agent && !actor.pid;
      if (human && verdict === "approve" && scope !== "architecture" && approver !== null && !d.threads.length && !d.replies.length && !body) {
        throw new ReviewError(alreadyApprovedText(approver, actor.name, publications(r).length), 409);
      }
      const request = scope === "architecture" && role === "author";
      if (request && !currentManifest(r)) {
        throw new ReviewError(`Nothing to review: send a manifest first (the owner publishes it with lr publish).`, 409);
      }
      if (!request && !d.threads.length && !d.replies.length && !body && verdict === "comment") {
        throw new ReviewError("Nothing to send: no draft and no message.", 409);
      }
      const createPr = human && verdict === "approve" && scope !== "architecture" && input.createPrWhenReady === true;
      return writeRound(r, { author: actor, role, verdict, body, revision: lastRev(r).n, scope, drafts: true, createPrWhenReady: createPr }).round;
    });
  }

  roundFeedback(id: number, roundId: number): string {
    const r = this.get(id);
    const round = r.rounds.find((x) => x.id === roundId);
    if (!round) throw new ReviewError(`Round ${roundId} not found.`, 404);
    return this.feedback(r, round);
  }

  feedback(r: Review, round: Round): string {
    return feedbackForRound(r, round, this.placer(r, round.revision), this.mediaPath(r));
  }

  placer(r: Review, n: number): Placer {
    const rev = revisionOf(r, n);
    const cache = new Map<string, Map<string, FileDiff>>();
    const manifest = currentManifest(r)?.data ?? null;
    return (t) => this.position(t, rev, [], cache, manifest);
  }

  setViewed(id: number, actor: Actor, path: string, blob: string | null): void {
    this.store.update(id, (r) => {
      const mine = (r.viewed[actor.name] ??= {});
      if (blob) mine[path] = blob;
      else delete mine[path];
    });
  }

  fileLines(id: number, path: string, side: Side, revision?: number): string[] {
    const r = this.get(id);
    const rev = revisionOf(r, revision);
    const content = g.showFile(this.root, side === "new" ? rev.head : rev.base, path);
    if (content === null) throw new ReviewError(`${path} not found.`, 404);
    return g.fileLines(content);
  }

  currentDiff(r: Review): FileDiff[] {
    const rev = lastRev(r);
    return parseDiff(g.diff(this.root, rev.base, rev.head));
  }

  missingCommits(r: Review): string | null {
    const rev = lastRev(r);
    if (g.hasCommit(this.root, rev.head) && g.hasCommit(this.root, rev.base)) return null;
    const remotes = g.remotes(this.root);
    const remote = remotes.includes("origin") ? "origin" : (remotes[0] ?? "origin");
    return `This review's commits are missing: git fetch ${remote} ${r.shared?.head ?? r.head}`;
  }

  view(id: number, me: Actor): ReviewView {
    const r = this.get(id);
    const missing = this.missingCommits(r);
    if (missing) throw new ReviewError(missing, 409);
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
    const manifest = currentManifest(r)?.data ?? null;
    const named = <T extends { author: Actor }>(x: T): T => ({ ...x, author: { ...x.author, name: displayName(r, x.author) } });
    const threads: ThreadView[] = r.threads
      .filter((t) => !t.draft || same(t.author, me))
      .map((t) => ({
        ...named(t),
        comments: t.comments.filter((c) => !c.draft || same(c.author, me)).map(named),
        pos: this.position(t, rev, files, cache, manifest),
        ...(byRemovedReviewer(r, t) ? { authorRemoved: true as const } : {}),
      }));

    const { threads: _t, viewed: _v, nextId: _n, manifests: _m, ...rest } = r;
    const review = { ...rest, author: named(r).author, rounds: r.rounds.map(named) };
    const d = this.drafts(r, me);
    const mv = this.manifestView(r, rev, files);
    const grouping = mv ? groupFiles(mv.current.data, mv.symbols, files) : null;
    return {
      me,
      review,
      summary: this.summary(r),
      files: fileViews,
      threads,
      commits: g.commitsBetween(this.root, rev.base, rev.head),
      since,
      drafts: d.threads.length + d.replies.length,
      manifest: mv,
      codeGroups: grouping?.groups ?? null,
      hiddenTests: grouping?.hiddenTests ?? [],
      participants: this.participantViews(r),
      publication: (() => {
        const pubs = publications(r);
        const pub = pubs.at(-1);
        return pub ? { uid: pub.uid, n: pubs.length, revision: pub.revision, review: pub.scope === "architecture" ? "architecture" : "code", at: pub.at } : null;
      })(),
      attention: attentionPoints(r, mv?.current.data),
    };
  }

  /** `files` is the base..head diff of `rev` when the caller has parsed it already. */
  manifestView(r: Review, rev: Revision, files?: FileDiff[]): ManifestView | null {
    const current = currentManifest(r);
    if (!current) return null;
    const from = revisionOf(r, current.revision).head;
    let changes = new Map<string, FileDiff>();
    let touched: string[] = [];
    let behind = 0;
    let newFiles: string[] = [];
    if (from !== rev.head && g.hasCommit(this.root, from) && g.hasCommit(this.root, rev.head)) {
      const diff = parseDiff(g.diff(this.root, from, rev.head, { context: 0 }));
      changes = new Map(diff.map((f) => [f.oldPath, f]));
      touched = [...new Set(diff.flatMap((f) => [f.path, f.oldPath]))];
      behind = g.countCommits(this.root, from, rev.head) ?? 0;
      const described = revisionOf(r, current.revision);
      if (g.hasCommit(this.root, described.base)) {
        const before = new Set(parseDiff(g.diff(this.root, described.base, from, { context: 0 })).map((f) => f.path));
        newFiles = (files ?? parseDiff(g.diff(this.root, rev.base, rev.head, { context: 0 })))
          .map((f) => f.path)
          .filter((p) => !before.has(p));
      }
    }
    return {
      current,
      versions: r.manifests.length,
      behind,
      newFiles,
      symbols: mapSymbols(current.data, changes),
      lines: mapLineRefs(current.data, changes),
      changedComponents: componentsTouched(current.data.components, touched),
    };
  }

  position(
    t: Thread,
    rev: Revision,
    files: FileDiff[],
    cache = new Map<string, Map<string, FileDiff>>(),
    manifest: Manifest | null = null,
  ): ThreadPosition {
    if (t.target) return { side: "new", path: "", start: 0, end: 0, outdated: false, missing: !targetExists(manifest, t.target) };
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
    const change = changes.get(t.path);
    const path = change && change.status !== "deleted" ? change.path : t.path;
    const m = mapRange(change?.hunks ?? [], t.start, t.end);
    return { side: t.side, path, start: m.start, end: m.end, outdated: m.outdated, missing: !inDiff(path) };
  }
}
