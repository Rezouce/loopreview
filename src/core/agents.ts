import {
  lastPublication, limitedPublications, ownerOf, publicationScope, publications, publishedRevision, reviewersOf,
} from "./approval.ts";
import * as g from "./git.ts";
import { ATTENTION_LABEL, formatIssues, parseTarget, TARGET_SYNTAX, type ManifestIssue } from "./manifest.ts";
import { importMedia } from "./media.ts";
import type {
  Actor, Comment, CommentAction, Kind, Manifest, ManifestVersion, Notify, Participant, Review, ReviewSummary, Round, Side, Thread, Verdict,
} from "./model.ts";
import { INPUT_KINDS, VERDICTS } from "./model.ts";
import { markRun, resolveKey, saveKey, updateNotify, type KeyRef } from "./keys.ts";
import { ReviewError, type Reviews, type ThreadAnchor } from "./reviews.ts";
import { newUid } from "./sync.ts";

/**
 * What agents do, identified by their key: create the review (owner), publish (owner: manifest,
 * replies, commits; reviewer: comments, replies, verdict), join, stop, close. Each round is
 * validated in full before anything is written.
 */

/** Rejected publish: every error, with its JSON path. Nothing is saved. */
export class PublishError extends ReviewError {
  constructor(readonly errors: ManifestIssue[]) {
    super(`Publish rejected, nothing was saved (${errors.length} error${errors.length > 1 ? "s" : ""}):\n${formatIssues(errors)}`, 400);
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const show = (v: unknown) => (v === undefined ? "missing" : JSON.stringify(v));
const iso = () => new Date().toISOString();

const CREATE_FIELDS = ["title", "base", "description", "manifest"];
const OWNER_FIELDS = ["manifest", "replies", "message"];
const REVIEWER_FIELDS = ["publication", "verdict", "body", "comments", "replies"];
const CREATE_ONLY = ["title", "base", "description"];
const REVIEWER_ONLY = ["publication", "verdict", "body", "comments"];
const OWNER_ONLY = ["manifest", "message"];

type Form = "create" | "owner" | "reviewer";

/** Errors collected with their JSON path. */
class Issues {
  readonly list: ManifestIssue[] = [];
  add(path: string, message: string) {
    this.list.push({ path, message });
  }
  /** Unknown fields, or fields reserved for the other role: the error says which. */
  fields(o: Obj, form: Form) {
    const allowed = form === "create" ? CREATE_FIELDS : form === "owner" ? OWNER_FIELDS : REVIEWER_FIELDS;
    for (const k of Object.keys(o)) {
      if (allowed.includes(k)) continue;
      if (form !== "reviewer" && REVIEWER_ONLY.includes(k)) {
        this.add(k, form === "owner" ? "reviewers only; this key is the owner's" : "reviewers only (lr start-reviewing)");
      } else if (form === "reviewer" && k === "revision") {
        this.add(k, "replaced by publication: the number of the owner's publication given in your context");
      } else if (form === "reviewer" && (OWNER_ONLY.includes(k) || CREATE_ONLY.includes(k))) {
        this.add(k, "owner only; this key is a reviewer's");
      } else if (form === "owner" && CREATE_ONLY.includes(k)) {
        this.add(k, "only when creating the review (lr publish without --key)");
      } else if (form === "create" && (k === "replies" || k === "message")) {
        this.add(k, "not at creation: the review does not exist yet; publish it afterwards with lr publish --key");
      } else this.add(k, `unknown field (expected: ${allowed.join(", ")})`);
    }
  }
  text(o: Obj, key: string, path: string, required: boolean): string | undefined {
    const v = o[key];
    if (v === undefined && !required) return undefined;
    if (typeof v !== "string" || (required && !v.trim())) {
      this.add(path, `expected ${required ? "a non-empty" : "a"} string (got: ${show(v)})`);
      return undefined;
    }
    return v;
  }
  /** List of objects: returns the valid items with their path. */
  objects(o: Obj, key: string): [Obj, string][] {
    const v = o[key];
    if (v === undefined) return [];
    if (!Array.isArray(v)) {
      this.add(key, "expected a list");
      return [];
    }
    const out: [Obj, string][] = [];
    v.forEach((x, i) => (isObj(x) ? out.push([x, `${key}[${i}]`]) : this.add(`${key}[${i}]`, "expected an object")));
    return out;
  }
  keys(o: Obj, path: string, allowed: string[]) {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) this.add(`${path}.${k}`, `unknown field (expected: ${allowed.join(", ")})`);
  }
  throwIfAny() {
    if (this.list.length) throw new PublishError(this.list);
  }
}

/** The JSON file sent to lr publish must be an object. */
function payloadObject(payload: unknown): Obj {
  if (!isObj(payload)) throw new PublishError([{ path: "", message: `expected a JSON object (got: ${Array.isArray(payload) ? "a list" : show(payload)})` }]);
  return payload;
}

/** "T3", "t3", "3" or 3: thread number. */
function threadNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? v : null;
  const m = typeof v === "string" ? /^[Tt]?(\d+)$/.exec(v.trim()) : null;
  return m ? Number(m[1]) : null;
}

const prefixed = (prefix: string, issues: ManifestIssue[]) => issues.map((e) => ({ path: e.path ? `${prefix}.${e.path}` : prefix, message: e.message }));

const actorOf = (p: Participant): Actor => ({ name: p.name, agent: true, pid: p.pid });

/** One millisecond between items written together: ordering by date stays the order of writing. */
function stamper() {
  const t0 = Date.now();
  let k = 0;
  return () => new Date(t0 + k++).toISOString();
}

const NAME_MAX = 60;
function checkName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const n = name.trim();
  if (!n || n.length > NAME_MAX) throw new ReviewError(`--name expects a name of 1 to ${NAME_MAX} characters.`);
  return n;
}

export const MISSION_MAX = 2000;
/** `--mission`: optional, but never empty; set once, when the reviewer joins. */
function checkMission(mission: string | undefined): string | undefined {
  if (mission === undefined) return undefined;
  const m = mission.trim();
  if (!m) throw new ReviewError("--mission expects a text: what this reviewer should focus on (leave the option out to review the whole branch).");
  if (m.length > MISSION_MAX) throw new ReviewError(`--mission expects at most ${MISSION_MAX} characters (got ${m.length}).`);
  return m;
}

interface Reply {
  thread: number;
  action?: CommentAction;
  body: string;
  fixedIn?: string;
}

interface NewThread {
  anchor: ThreadAnchor;
  kind: Kind;
  body: string;
  suggestion?: string;
}

export interface CreateResult {
  review: Review;
  participant: Participant;
  key: string;
  /** Base taken by default (the repository's default branch): shown in the output. */
  baseDefaulted: boolean;
  warnings: ManifestIssue[];
}

export interface OwnerPublishResult {
  role: "owner";
  review: Review;
  round: Round;
  manifest: ManifestVersion | null;
  replies: number;
  /** Branch linked by --branch. */
  linked: string | null;
  warnings: ManifestIssue[];
}

export interface ReviewerPublishResult {
  role: "reviewer";
  review: Review;
  round: Round;
  threads: Thread[];
  replies: number;
}

export class Agents {
  constructor(readonly reviews: Reviews) {}

  private get store() {
    return this.reviews.store;
  }

  private get root() {
    return this.reviews.root;
  }

  /** The review (up to date with its branch) and the participant of a key. */
  key(key: string | undefined): KeyRef {
    const k = resolveKey(this.store, key);
    const review = this.reviews.get(k.reviewId);
    return { key: k.key, review, participant: review.participants.find((p) => p.pid === k.participant.pid)!, local: k.local };
  }

  /* ---------- creation ---------- */

  /** lr publish without a key: creates the review of the current branch, its owner and its first publication. */
  create(input: { payload: unknown; baseDir: string; notify: Notify; name?: string }): CreateResult {
    const name = checkName(input.name) ?? "owner";
    const o = payloadObject(input.payload);
    const issues = new Issues();
    issues.fields(o, "create");
    const title = issues.text(o, "title", "title", true);
    const description = issues.text(o, "description", "description", false) ?? "";
    const baseGiven = issues.text(o, "base", "base", false)?.trim();
    if (o.manifest === undefined) issues.add("manifest", "required: the review's manifest (at least version and review)");

    const head = g.currentBranch(this.root);
    if (!head) throw new ReviewError("HEAD is detached: switch to the branch to review (git switch <branch>), then run lr publish again.");
    const base = baseGiven || g.defaultBase(this.root);
    const baseSha = base ? g.revParse(this.root, base) : null;
    if (!base) issues.add("base", "cannot guess the repository's default branch: set base");
    else if (!baseSha) issues.add("base", `unknown ref: ${base}`);
    else if (base === head) {
      throw new ReviewError(`You are on ${head}, which is the base: create the branch for your work (git switch -c <branch>), then run lr publish again.`);
    }
    const existing = this.reviews.list().find((r) => r.state === "open" && r.head === head);
    if (existing) {
      throw new ReviewError(
        ownerOf(existing)
          ? `A review is already open on ${head}: #${existing.id} (uid ${existing.uid}). Use its owner's key: lr publish --key <key> --file …`
          : `A review is already open on ${head}: #${existing.id} (uid ${existing.uid}), created from the web UI, with no owner. Close it in the web UI, then run lr publish again.`,
        409,
      );
    }
    const headSha = g.revParse(this.root, head)!;
    let manifest: Manifest | null = null;
    let warnings: ManifestIssue[] = [];
    if (o.manifest !== undefined) {
      // No media folder yet: no media id is saved yet (numbers start at 1).
      const res = this.reviews.checkManifest(headSha, o.manifest, input.baseDir, this.store.mediaDir(0));
      warnings = prefixed("manifest", res.warnings);
      issues.list.push(...prefixed("manifest", res.errors));
      manifest = res.manifest;
      if (manifest && baseSha) this.checkCodeHasCommits(manifest, baseSha, headSha, base!, issues);
    }
    issues.throwIfAny();

    const now = iso();
    const participant: Participant = { pid: newUid(), role: "owner", name, agent: true, joinedAt: now };
    const actor = actorOf(participant);
    const review = this.reviews.create({ base: base!, head, title: title!.trim(), description: description.trim(), author: actor }, (r) => {
      r.participants.push(participant);
      const data = importMedia(manifest!, input.baseDir, this.store.mediaDir(r.id));
      r.manifests.push({ n: 1, uid: newUid(), revision: 1, at: now, author: actor, data });
      r.rounds.push({
        id: r.nextId++,
        uid: newUid(),
        author: actor,
        role: "author",
        verdict: "comment",
        body: "",
        at: now,
        revision: 1,
        threadIds: [],
        commentRefs: [],
        ...(publicationScope(r) ? { scope: publicationScope(r)! } : {}),
      });
    });
    const key = saveKey(this.store, review.uid, participant.pid, input.notify);
    return { review, participant, key, baseDefaulted: !baseGiven, warnings };
  }

  /** `review: "code"`: the branch must have at least one commit relative to the base. */
  private checkCodeHasCommits(m: Manifest, baseSha: string, headSha: string, base: string, issues: Issues) {
    if (m.review !== "code") return;
    const mb = g.mergeBase(this.root, baseSha, headSha);
    if (!g.countCommits(this.root, mb, headSha)) {
      issues.add("manifest.review", `"code" but the branch has no commit relative to ${base}: publish an "architecture" review until the code is ready`);
    }
  }

  /* ---------- publishing with a key ---------- */

  publish(ref: KeyRef, payload: unknown, baseDir: string, opts: { branch?: string } = {}): OwnerPublishResult | ReviewerPublishResult {
    return ref.participant.role === "owner" ? this.publishOwner(ref, payload, baseDir, opts) : this.publishReviewer(ref, payload, opts);
  }

  private publishOwner(ref: KeyRef, payload: unknown, baseDir: string, opts: { branch?: string }): OwnerPublishResult {
    let r = ref.review;
    if (r.state !== "open") throw new ReviewError(`Review #${r.id} is closed: reopen it (lr close --key <key> --undo) before publishing.`, 409);
    const current = g.currentBranch(this.root);
    let branch = r.head;
    if (opts.branch !== undefined) {
      const b = opts.branch.trim();
      if (b !== current) {
        throw new ReviewError(`--branch ${b}: you are on ${current ?? "a detached HEAD"}. Switch to the branch to link (git switch ${b}), then run again.`);
      }
      if (b === r.base) throw new ReviewError(`--branch ${b} is the review's base: link the branch of your work.`);
      const other = this.reviews.list().find((x) => x.id !== r.id && x.state === "open" && x.head === b);
      if (other) throw new ReviewError(`${b} is already tracked by review #${other.id} (uid ${other.uid}).`, 409);
      branch = b;
    } else if (current !== r.head) {
      throw new ReviewError(
        current
          ? `The review tracks ${r.head}, you are on ${current}: run again with --branch ${current} to link it.`
          : `HEAD is detached: switch to the review's branch (git switch ${r.head}), then run again.`,
      );
    }
    const headSha = g.revParse(this.root, branch);
    if (!headSha) throw new ReviewError(`Branch not found: ${branch}`, 404);

    const pubs = publications(r);
    const summary = this.reviews.summary(r);
    if (limitedPublications(r) >= r.maxRounds && !summary.readyForPr) {
      throw new ReviewError(`Limit of ${r.maxRounds} publication${r.maxRounds === 1 ? "" : "s"} reached: the human must decide in the web UI (lr serve).`, 409);
    }

    const o = payloadObject(payload);
    const issues = new Issues();
    issues.fields(o, "owner");
    const message = issues.text(o, "message", "message", false)?.trim() ?? "";
    let manifest: Manifest | null = null;
    let warnings: ManifestIssue[] = [];
    if (o.manifest !== undefined) {
      const res = this.reviews.checkManifest(headSha, o.manifest, baseDir, this.store.mediaDir(r.id));
      warnings = prefixed("manifest", res.warnings);
      issues.list.push(...prefixed("manifest", res.errors));
      manifest = res.manifest;
      const baseSha = g.revParse(this.root, r.base);
      if (manifest && baseSha) this.checkCodeHasCommits(manifest, baseSha, headSha, r.base, issues);
    }
    const replies = this.ownerReplies(r, o, headSha, issues);
    issues.throwIfAny();

    const publishedHead = r.revisions.find((x) => x.n === publishedRevision(r))!.head;
    // Local branch behind the published head (not updated yet, or reset backwards):
    // publishing would move the review back to code already superseded.
    if (headSha !== publishedHead && g.hasCommit(this.root, publishedHead) && g.isAncestor(this.root, headSha, publishedHead)) {
      throw new ReviewError(
        `The local branch ${branch} (${headSha.slice(0, 8)}) is behind the published head (${publishedHead.slice(0, 8)}): ` +
          `publishing now would move the review back. ${behindAdvice(publishedHead)}`,
        409,
      );
    }
    if (!manifest && !replies.length && publishedHead === headSha && branch === r.head) {
      const last = lastPublication(r);
      throw new ReviewError(
        `Nothing to publish: no manifest, no reply and no commit since publication ${pubs.length}` +
          `${last ? ` (revision ${last.revision}, ${publishedHead.slice(0, 8)})` : ""}.`,
        409,
      );
    }

    let linked: string | null = null;
    if (branch !== r.head) {
      r = this.reviews.link(r.id, branch);
      linked = branch;
    }
    // The published head is the branch's head, even when it went backwards (reset, rebase).
    r = this.reviews.recordHead(r.id, headSha);
    const rev = r.revisions[r.revisions.length - 1]!;
    const data = manifest ? importMedia(manifest, baseDir, this.store.mediaDir(r.id)) : null;
    const actor = actorOf(ref.participant);
    const res = this.store.update(r.id, (rr) => {
      if (rr.state !== "open") throw new ReviewError(`Review #${rr.id} is closed.`, 409);
      const stamp = stamper();
      let version: ManifestVersion | null = null;
      if (data) {
        version = { n: rr.manifests.length + 1, uid: newUid(), revision: rev.n, at: stamp(), author: actor, data };
        rr.manifests.push(version);
      }
      const commentRefs = this.applyReplies(rr, actor, replies, stamp);
      const scope = publicationScope(rr);
      const round: Round = {
        id: rr.nextId++,
        uid: newUid(),
        author: actor,
        role: "author",
        verdict: "comment",
        body: message,
        at: stamp(),
        revision: rev.n,
        threadIds: [],
        commentRefs,
        ...(scope ? { scope } : {}),
      };
      rr.rounds.push(round);
      return { round, version };
    });
    return { role: "owner", review: this.reviews.get(r.id), round: res.round, manifest: res.version, replies: replies.length, linked, warnings };
  }

  /** Owner replies: `fixed` (with `commit`), `dispute`, or a plain reply. */
  private ownerReplies(r: Review, o: Obj, headSha: string, issues: Issues): Reply[] {
    const out: Reply[] = [];
    const seen = new Set<number>();
    for (const [x, p] of issues.objects(o, "replies")) {
      issues.keys(x, p, ["thread", "action", "commit", "body"]);
      const tid = this.threadRef(r, x.thread, `${p}.thread`, seen, issues);
      const action = x.action;
      if (action !== undefined && action !== "fixed" && action !== "dispute") {
        issues.add(
          `${p}.action`,
          action === "resolve" || action === "reopen"
            ? `${action} is for reviewers only; the owner replies with fixed, dispute or a plain reply`
            : `expected one of: fixed, dispute, or none for a plain reply (got: ${show(action)})`,
        );
      }
      const body = issues.text(x, "body", `${p}.body`, action !== "fixed")?.trim() ?? "";
      let fixedIn: string | undefined;
      if (x.commit !== undefined) {
        if (action !== "fixed") issues.add(`${p}.commit`, "only with action: \"fixed\"");
        else if (typeof x.commit !== "string" || !x.commit.trim()) issues.add(`${p}.commit`, `expected a commit sha (got: ${show(x.commit)})`);
        else {
          const sha = g.revParse(this.root, x.commit.trim());
          if (!sha) issues.add(`${p}.commit`, `unknown commit: ${x.commit}`);
          else if (!g.isAncestor(this.root, sha, headSha)) issues.add(`${p}.commit`, `${x.commit} is not on the published branch`);
          else fixedIn = sha;
        }
      } else if (action === "fixed") fixedIn = headSha;
      if (tid !== null) out.push({ thread: tid, body, ...(action === "fixed" || action === "dispute" ? { action } : {}), ...(fixedIn ? { fixedIn } : {}) });
    }
    return out;
  }

  /** A published thread of the review, cited only once in `replies`. */
  private threadRef(r: Review, v: unknown, path: string, seen: Set<number>, issues: Issues): number | null {
    const n = threadNumber(v);
    if (n === null) {
      issues.add(path, `expected a thread number, for example "T3" (got: ${show(v)})`);
      return null;
    }
    const t = r.threads.find((x) => x.id === n && !x.draft);
    if (!t) {
      issues.add(path, `thread T${n} not found in review #${r.id}`);
      return null;
    }
    if (seen.has(n)) {
      issues.add(path, `T${n} is already cited: one reply per thread per publication`);
      return null;
    }
    seen.add(n);
    return n;
  }

  /** Adds the replies (published right away) and changes the threads' status. */
  private applyReplies(rr: Review, actor: Actor, replies: Reply[], stamp: () => string): [number, number][] {
    const refs: [number, number][] = [];
    for (const rep of replies) {
      const t = rr.threads.find((x) => x.id === rep.thread);
      if (!t) throw new ReviewError(`Thread T${rep.thread} not found.`, 404);
      const c: Comment = {
        id: rr.nextId++,
        uid: newUid(),
        author: actor,
        body: rep.body,
        at: stamp(),
        draft: false,
        ...(rep.action ? { action: rep.action } : {}),
        ...(rep.fixedIn ? { fixedIn: rep.fixedIn } : {}),
      };
      // The human's drafts stay after the published comments.
      const firstDraft = t.comments.findIndex((x, i) => i > 0 && x.draft);
      if (firstDraft < 0) t.comments.push(c);
      else t.comments.splice(firstDraft, 0, c);
      if (rep.action) t.status = STATUS_AFTER[rep.action];
      refs.push([t.id, c.id]);
    }
    return refs;
  }

  private publishReviewer(ref: KeyRef, payload: unknown, opts: { branch?: string }): ReviewerPublishResult {
    const r = ref.review;
    const p = ref.participant;
    if (p.stopped) throw new ReviewError(`You are no longer reviewing this review (${STOP_LABEL[p.stopped.reason]}): your key now only accepts lr resume.`, 409);
    if (r.state !== "open") throw new ReviewError(`Review #${r.id} is closed: nothing to send.`, 409);
    if (opts.branch !== undefined) throw new ReviewError("--branch is for the owner only.");
    const o = payloadObject(payload);
    const issues = new Issues();
    issues.fields(o, "reviewer");

    // The reviewed publication sets everything: the revision of the lines, the manifest of the targets, the scope of the verdict.
    const pubs = publications(r);
    let pub: Round | null = null;
    const n = o.publication;
    if (n === undefined) issues.add("publication", "required: the number of the owner's publication you reviewed (the one in your context)");
    else if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > pubs.length) {
      issues.add("publication", `unknown publication ${show(n)} (owner's publications: 1 to ${pubs.length}): use the one in your context (lr resume)`);
    } else pub = pubs[(n as number) - 1]!;
    if (o.verdict === undefined) issues.add("verdict", `required: ${VERDICTS.join(", ")}`);
    else if (!VERDICTS.includes(o.verdict as Verdict)) issues.add("verdict", `expected one of: ${VERDICTS.join(", ")} (got: ${show(o.verdict)})`);
    // An approval only covers what the reviewer read: it must be on the latest publication.
    else if (pub && o.verdict === "approve" && n !== pubs.length) {
      issues.add("publication", `publication ${n} is stale: the latest is ${pubs.length}, read it with lr resume`);
    }
    const body = issues.text(o, "body", "body", false)?.trim() ?? "";
    const revision = pub?.revision ?? null;
    const threads = this.reviewerComments(r, o, revision, pub ? manifestOfPublication(r, pub) : null, issues);
    const replies = this.reviewerReplies(r, p, o, issues);
    if (pub && VERDICTS.includes(o.verdict as Verdict)) {
      // What the round contains, valid or not: an anchoring error must not add "empty round".
      const sent = (k: string) => (Array.isArray(o[k]) ? (o[k] as unknown[]) : []);
      const input = { newFix: sent("comments").some((c) => isObj(c) && c.kind === "fix"), empty: !sent("comments").length && !sent("replies").length };
      this.checkLoop(r, p, o.verdict as Verdict, n === pubs.length, input, replies, issues);
    }
    issues.throwIfAny();

    const actor = actorOf(p);
    const scope = pub!.scope;
    const res = this.store.update(r.id, (rr) => {
      if (rr.state !== "open") throw new ReviewError(`Review #${rr.id} is closed.`, 409);
      if (rr.participants.find((x) => x.pid === p.pid)?.stopped) throw new ReviewError("You are no longer reviewing this review.", 409);
      const stamp = stamper();
      const created: Thread[] = [];
      for (const nt of threads) {
        const at = stamp();
        const t: Thread = {
          id: rr.threads.reduce((m, x) => Math.max(m, x.id), 0) + 1,
          uid: newUid(),
          ...nt.anchor,
          kind: nt.kind,
          status: "open",
          draft: false,
          author: actor,
          comments: [
            { id: rr.nextId++, uid: newUid(), author: actor, body: nt.body, at, draft: false, ...(nt.suggestion !== undefined ? { suggestion: nt.suggestion } : {}) },
          ],
          createdAt: at,
        };
        rr.threads.push(t);
        created.push(t);
      }
      const commentRefs = this.applyReplies(rr, actor, replies, stamp);
      const round: Round = {
        id: rr.nextId++,
        uid: newUid(),
        author: actor,
        role: "reviewer",
        verdict: o.verdict as Verdict,
        body,
        at: stamp(),
        revision: revision!,
        publication: pub!.uid,
        threadIds: created.map((t) => t.id),
        commentRefs,
        ...(scope ? { scope } : {}),
      };
      rr.rounds.push(round);
      return { round, created };
    });
    return { role: "reviewer", review: this.reviews.get(r.id), round: res.round, threads: res.created, replies: replies.length };
  }

  /**
   * A round on the latest publication must move the loop forward, otherwise owner and reviewer
   * wait for each other:
   * - each of the reviewer's threads waiting for their reaction (the owner marked it fixed, or
   *   replied last) gets `resolve`, `reopen` or a reply;
   * - `approve` leaves none of their blocking threads unresolved;
   * - `changes` leaves at least one blocking thread for the owner to handle: a new `fix`, a
   *   reopened thread, or an open `fix` that is not waiting for the reviewer (or that they reply to
   *   in this round);
   * - `comment` contains at least one comment or one reply.
   * On an earlier publication (stale context), only the `changes` rule applies.
   */
  private checkLoop(
    r: Review,
    me: Participant,
    verdict: Verdict,
    last: boolean,
    input: { newFix: boolean; empty: boolean },
    replies: Reply[],
    issues: Issues,
  ) {
    const ownerPid = ownerOf(r)?.pid;
    const replied = new Map(replies.map((x) => [x.thread, x]));
    const mine = r.threads.filter((t) => !t.draft && t.author.pid === me.pid && t.status !== "resolved");
    const answered = (t: Thread) => t.comments.filter((c) => !c.draft).at(-1)?.author.pid === ownerPid;
    for (const t of last ? mine : []) {
      if (replied.has(t.id)) continue;
      if (t.status === "fixed") issues.add("replies", `T${t.id}: the owner marked it fixed, reply to it: resolve, reopen or a reply`);
      else if (answered(t)) issues.add("replies", `T${t.id}: the owner replied to it, reply to it: resolve, reopen or a reply`);
    }
    // Status of each of their `fix` threads after this round.
    const after = (t: Thread) => {
      const a = replied.get(t.id)?.action;
      return a === "resolve" ? "resolved" : a === "reopen" ? "open" : t.status;
    };
    const fixes = mine.filter((t) => t.kind === "fix");
    if (verdict === "approve" && last) {
      const left = fixes.filter((t) => after(t) === "open" || after(t) === "fixed");
      if (left.length) {
        issues.add(
          "verdict",
          `approve leaves ${left.map((t) => `T${t.id}`).join(", ")} blocking: resolve if the fix is right, otherwise changes with reopen`,
        );
      }
    } else if (verdict === "changes") {
      const blocking =
        input.newFix ||
        fixes.some((t) => replied.get(t.id)?.action === "reopen" || (after(t) === "open" && (!answered(t) || replied.has(t.id))));
      if (!blocking) issues.add("verdict", "changes needs at least one `fix` comment (or a reopened `fix` thread); otherwise use comment");
    } else if (verdict === "comment" && last && input.empty) {
      issues.add("verdict", "empty round: approve, or changes with a fix comment, or comment with at least one comment");
    }
  }

  /** The reviewer's new threads, anchored to the published revision they reviewed (carried forward afterwards like any thread). */
  private reviewerComments(r: Review, o: Obj, revision: number | null, manifest: ManifestVersion | null, issues: Issues): NewThread[] {
    const out: NewThread[] = [];
    for (const [c, p] of issues.objects(o, "comments")) {
      issues.keys(c, p, ["path", "line", "endLine", "side", "target", "kind", "body", "suggestion"]);
      const before = issues.list.length;
      const kind = c.kind as Kind;
      if (c.kind === undefined) issues.add(`${p}.kind`, `required: ${INPUT_KINDS.join(", ")}`);
      else if (!INPUT_KINDS.includes(kind)) issues.add(`${p}.kind`, `expected one of: ${INPUT_KINDS.join(", ")} (got: ${show(c.kind)})`);
      const suggestion = issues.text(c, "suggestion", `${p}.suggestion`, false);
      const body = issues.text(c, "body", `${p}.body`, suggestion === undefined)?.trim() ?? "";
      let input: { target?: ReturnType<typeof parseTarget>; path?: string; start?: number; end?: number; side?: Side } | null = null;
      if (c.target !== undefined) {
        for (const k of ["path", "line", "endLine", "side", "suggestion"]) if (c[k] !== undefined) issues.add(`${p}.${k}`, "not applicable to a comment with a target (whole review or manifest)");
        const target = typeof c.target === "string" ? parseTarget(c.target) : null;
        if (!target) issues.add(`${p}.target`, `expected a target: ${TARGET_SYNTAX} (got: ${show(c.target)})`);
        else input = { target };
      } else {
        const path = issues.text(c, "path", `${p}.path`, true);
        const line = c.line;
        const end = c.endLine ?? line;
        if (!Number.isInteger(line) || (line as number) < 1) issues.add(`${p}.line`, `expected a line number, starting at 1 (got: ${show(line)})`);
        else if (!Number.isInteger(end) || (end as number) < (line as number)) issues.add(`${p}.endLine`, `expected a line number, at least line (got: ${show(c.endLine)})`);
        if (c.side !== undefined && c.side !== "new" && c.side !== "old") issues.add(`${p}.side`, `expected one of: new, old (got: ${show(c.side)})`);
        if (c.path === undefined && c.line === undefined) issues.add(p, "path and line (code) or target (@review for the whole review, or a manifest block) required");
        if (path) input = { path, start: line as number, end: end as number, side: (c.side as Side) ?? "new" };
      }
      // The anchor (file, lines, target) is only checked once the shape is right and the revision is known.
      if (issues.list.length !== before || !input || revision === null) continue;
      try {
        const anchor = input.target
          ? this.reviews.targetAnchor(r, { target: input.target, body }, manifest, revision)
          : this.reviews.lineAnchor(r, { path: input.path, start: input.start, end: input.end, side: input.side, revision, body });
        out.push({ anchor, kind, body, ...(suggestion !== undefined ? { suggestion } : {}) });
      } catch (e) {
        if (!(e instanceof ReviewError)) throw e;
        issues.add(p, e.message.replace(/\.$/, ""));
      }
    }
    return out;
  }

  /**
   * Reviewer replies: `resolve`, `reopen` (with the reason), or a plain reply. They only resolve or
   * reopen their own threads; they can reply to any. (The human, in the web UI, resolves anything.)
   */
  private reviewerReplies(r: Review, me: Participant, o: Obj, issues: Issues): Reply[] {
    const out: Reply[] = [];
    const seen = new Set<number>();
    for (const [x, p] of issues.objects(o, "replies")) {
      issues.keys(x, p, ["thread", "action", "body"]);
      const tid = this.threadRef(r, x.thread, `${p}.thread`, seen, issues);
      const action = x.action;
      if (action !== undefined && action !== "resolve" && action !== "reopen") {
        issues.add(
          `${p}.action`,
          action === "fixed" || action === "dispute"
            ? `${action} is for the owner only; a reviewer replies with resolve, reopen or a plain reply`
            : `expected one of: resolve, reopen, or none for a plain reply (got: ${show(action)})`,
        );
      }
      if (tid !== null && (action === "resolve" || action === "reopen")) {
        const t = r.threads.find((y) => y.id === tid)!;
        if (t.author.pid !== me.pid) {
          issues.add(`${p}.action`, `T${tid} was opened by ${t.author.name}, not by you: only whoever opened it resolves or reopens it (a plain reply is still possible)`);
        }
      }
      const body = issues.text(x, "body", `${p}.body`, action !== "resolve")?.trim() ?? "";
      if (tid !== null) out.push({ thread: tid, body, ...(action === "resolve" || action === "reopen" ? { action } : {}) });
    }
    return out;
  }

  /* ---------- participants ---------- */

  /** lr start-reviewing: a new reviewer joins the review and gets their key. */
  startReviewing(ref: string, notify: Notify, name?: string, mission?: string): KeyRef {
    const wanted = checkName(name);
    const focus = checkMission(mission);
    const r0 = this.reviews.get(this.reviews.resolveId(ref));
    if (r0.state !== "open") throw new ReviewError(`Review #${r0.id} is closed: nothing to review.`, 409);
    if (!ownerOf(r0)) {
      throw new ReviewError(`Review #${r0.id} has no owner (created from the web UI): no publication to review. The owner creates their review with lr publish.`, 409);
    }
    const pid = newUid();
    this.store.update(r0.id, (r) => {
      const taken = new Set(r.participants.map((x) => x.name.toLowerCase()));
      let n = wanted;
      if (n && taken.has(n.toLowerCase())) throw new ReviewError(`The name "${n}" is already taken in this review: choose another one (--name).`, 409);
      for (let i = reviewersOf(r).length + 1; !n; i++) if (!taken.has(`reviewer ${i}`)) n = `reviewer ${i}`;
      // The relaunch known here on arrival: it does not concern this reviewer (see beforeRelaunch).
      r.participants.push({
        pid,
        role: "reviewer",
        name: n,
        agent: true,
        joinedAt: iso(),
        ...(r.relaunchedAt ? { knownRelaunch: r.relaunchedAt } : {}),
        ...(focus ? { mission: focus } : {}),
      });
    });
    const key = saveKey(this.store, r0.uid, pid, notify);
    markRun(this.store, key, lastPublication(this.reviews.get(r0.id))?.uid);
    return this.key(key);
  }

  /** lr resume: reads the key again; a new contact replaces the old one. */
  resume(key: string | undefined, notify?: Notify): KeyRef {
    const ref = this.key(key);
    if (ref.participant.role === "reviewer") markRun(this.store, ref.key, lastPublication(ref.review)?.uid);
    if (!notify) return ref;
    updateNotify(this.store, ref.key, notify);
    return this.key(ref.key);
  }

  /** lr stop-reviewing: the reviewer stops reviewing. This is not an approval. */
  stopReviewing(ref: KeyRef): KeyRef {
    if (ref.participant.role !== "reviewer") throw new ReviewError("stop-reviewing is for reviewers only: the owner abandons the review with lr close --key <key>.", 403);
    if (ref.participant.stopped) throw new ReviewError(`You already stopped reviewing this review (${STOP_LABEL[ref.participant.stopped.reason]}).`, 409);
    this.store.update(ref.review.id, (r) => {
      const p = r.participants.find((x) => x.pid === ref.participant.pid)!;
      p.stopped ??= { at: iso(), reason: "stopped" };
    });
    return this.key(ref.key);
  }

  /** lr close: the owner abandons the review, or reopens it (--undo). */
  close(ref: KeyRef, undo: boolean): Review {
    if (ref.participant.role !== "owner") throw new ReviewError("close is for the owner only: a reviewer who stops reviewing uses lr stop-reviewing.", 403);
    const want = undo ? "open" : "closed";
    if (ref.review.state === want) throw new ReviewError(`Review #${ref.review.id} is already ${undo ? "open" : "closed"}.`, 409);
    return this.reviews.setState(ref.review.id, want);
  }
}

/**
 * What to do with a local branch behind the published head: catch it up (the published commit is
 * here, `git merge --ff-only` works even without a remote), or undo a published commit without
 * rewriting history (`git revert`), then publish.
 */
export function behindAdvice(publishedHead: string): string {
  return (
    `To catch up with the published head: git merge --ff-only ${publishedHead}. ` +
    "To undo a published commit: catch up first, then git revert <commit sha> and lr publish " +
    "(without rewriting history). git pull also works if the branch tracks an up-to-date remote."
  );
}

/** The manifest in force at a publication: the latest version saved with it or before. */
export function manifestOfPublication(r: Review, pub: Round): ManifestVersion | null {
  return r.manifests.filter((m) => m.at <= pub.at).at(-1) ?? null;
}

const STATUS_AFTER = { fixed: "fixed", dispute: "disputed", resolve: "resolved", reopen: "open" } as const;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Body of the GitHub pull request: description, manifest summary and attention points, outcome of the review. */
export function prBody(r: Review, s: ReviewSummary): string {
  const m = r.manifests.at(-1)?.data;
  const parts: string[] = [];
  if (r.description) parts.push(r.description);
  if (m?.summary?.trim()) parts.push(m.summary.trim());
  if (m?.attention?.length) {
    const items = m.attention.map(
      (a) => `- **${cap(ATTENTION_LABEL[a.level])}**: ${a.text.trim()}${a.refs?.length ? ` (${a.refs.map((x) => `\`${x}\``).join(", ")})` : ""}`,
    );
    parts.push(`### Attention points\n\n${items.join("\n")}`);
  }
  const n = s.round;
  const resolved = s.counts.resolved;
  parts.push(
    `---\nReviewed locally with LoopReview: ${n} publication${n === 1 ? "" : "s"}, ${resolved} thread${resolved === 1 ? "" : "s"} resolved` +
      (s.approvedBy.length ? `, approved by ${s.approvedBy.join(", ")}.` : "."),
  );
  return parts.join("\n\n");
}
export const STOP_LABEL = { stopped: "stop requested", unreachable: "unreachable", relaunched: "reviewers relaunched by the human" } as const;
