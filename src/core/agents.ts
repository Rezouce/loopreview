import {
  atRoundLimit, humanVerdict, lastPublication, ownerOf, publicationScope, publications, publishedRevision, reviewerInfos, reviewersOf,
} from "./approval.ts";
import * as g from "./git.ts";
import { parseChecks } from "./checks.ts";
import { parseReproduced, reproducibleProofs } from "./proofs.ts";
import { ANSWER_SYNTAX, manifestOfPublication, NOTE_MAX, needsAnswers, pointKey, replyId, takesAnswer, unanswered } from "./attention.ts";
import { ATTENTION_LABEL, formatIssues, kindOf, pointLabel, parseTarget, TARGET_SYNTAX, type ManifestIssue } from "./manifest.ts";
import { importMedia } from "./media.ts";
import type {
  Actor, AttentionAnswer, AttentionReply, Kind, Manifest, ManifestAttention, ManifestVersion, Notify, Participant, Review, ReviewSummary, Round, Side, Thread, Verdict,
} from "./model.ts";
import { ATTENTION_ANSWERS, INPUT_KINDS, VERDICTS } from "./model.ts";
import { markRun, markSeen, resolveKey, saveKey, updateNotify, type KeyRef } from "./keys.ts";
import { ReviewError, type Reviews } from "./reviews.ts";
import { newUid, writeRound, type NewReply, type NewThread } from "./rounds.ts";
import { roundIssues } from "./turn.ts";
import { isObj, type Obj, show } from "./json.ts";
import { shortSha } from "./text.ts";

export class PublishError extends ReviewError {
  constructor(readonly errors: ManifestIssue[]) {
    super(`Publish rejected, nothing was saved (${errors.length} error${errors.length > 1 ? "s" : ""}):\n${formatIssues(errors)}`, 400);
  }
}

const iso = () => new Date().toISOString();

const CREATE_FIELDS = ["title", "base", "description", "autoApprove", "manifest"];
const OWNER_FIELDS = ["manifest", "manifestUnchanged", "replies", "message"];
const REVIEWER_FIELDS = ["publication", "verdict", "body", "checks", "reproduced", "comments", "replies", "attention"];
const CREATE_ONLY = ["title", "base", "description", "autoApprove"];
const REVIEWER_ONLY = ["publication", "verdict", "body", "checks", "reproduced", "comments", "attention"];
const OWNER_ONLY = ["manifest", "manifestUnchanged", "message"];

type Form = "create" | "owner" | "reviewer";

class Issues {
  readonly list: ManifestIssue[] = [];
  add(path: string, message: string) {
    this.list.push({ path, message });
  }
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

function payloadObject(payload: unknown): Obj {
  if (!isObj(payload)) throw new PublishError([{ path: "", message: `expected a JSON object (got: ${Array.isArray(payload) ? "a list" : show(payload)})` }]);
  return payload;
}

function threadNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? v : null;
  const m = typeof v === "string" ? /^[Tt]?(\d+)$/.exec(v.trim()) : null;
  return m ? Number(m[1]) : null;
}

const prefixed = (prefix: string, issues: ManifestIssue[]) => issues.map((e) => ({ path: e.path ? `${prefix}.${e.path}` : prefix, message: e.message }));

const actorOf = (p: Participant): Actor => ({ name: p.name, agent: true, pid: p.pid });

const NAME_MAX = 60;
function checkName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const n = name.trim();
  if (!n || n.length > NAME_MAX) throw new ReviewError(`--name expects a name of 1 to ${NAME_MAX} characters.`);
  return n;
}

const MISSION_MAX = 2000;
function checkMission(mission: string | undefined): string | undefined {
  if (mission === undefined) return undefined;
  const m = mission.trim();
  if (!m) throw new ReviewError("--mission expects a text: what this reviewer should focus on (leave the option out to review the whole branch).");
  if (m.length > MISSION_MAX) throw new ReviewError(`--mission expects at most ${MISSION_MAX} characters (got ${m.length}).`);
  return m;
}

export interface CreateResult {
  review: Review;
  participant: Participant;
  key: string;
  baseDefaulted: boolean;
  warnings: ManifestIssue[];
}

export interface OwnerPublishResult {
  role: "owner";
  review: Review;
  round: Round;
  manifest: ManifestVersion | null;
  replies: number;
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

  key(key: string | undefined): KeyRef {
    const k = resolveKey(this.store, key);
    const review = this.reviews.get(k.reviewId);
    return { key: k.key, review, participant: review.participants.find((p) => p.pid === k.participant.pid)!, local: k.local };
  }

  create(input: { payload: unknown; baseDir: string; notify: Notify; name?: string }): CreateResult {
    const name = checkName(input.name) ?? "owner";
    const o = payloadObject(input.payload);
    const issues = new Issues();
    issues.fields(o, "create");
    const title = issues.text(o, "title", "title", true);
    const description = issues.text(o, "description", "description", false) ?? "";
    const baseGiven = issues.text(o, "base", "base", false)?.trim();
    if (o.manifest === undefined) issues.add("manifest", "required: the review's manifest (at least version and review)");
    if (o.autoApprove !== undefined && typeof o.autoApprove !== "boolean") {
      issues.add("autoApprove", `expected true or false (got: ${show(o.autoApprove)}): true only when the user said they will not review`);
    }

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
      const res = this.reviews.checkManifest(headSha, o.manifest, input.baseDir, null);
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
      if (o.autoApprove === true) r.autoApprove = true;
      const data = importMedia(manifest!, input.baseDir, this.store.mediaDir(r.id));
      writeRound(r, { author: actor, role: "author", verdict: "comment", body: "", revision: 1, manifest: data, scope: publicationScope }, now);
    });
    const key = saveKey(this.store, review.uid, participant.pid, input.notify);
    return { review, participant, key, baseDefaulted: !baseGiven, warnings };
  }

  private checkCodeHasCommits(m: Manifest, baseSha: string, headSha: string, base: string, issues: Issues) {
    if (m.review !== "code") return;
    const mb = g.mergeBase(this.root, baseSha, headSha);
    if (!g.countCommits(this.root, mb, headSha)) {
      issues.add("manifest.review", `"code" but the branch has no commit relative to ${base}: publish an "architecture" review until the code is ready`);
    }
  }

  publish(ref: KeyRef, payload: unknown, baseDir: string, opts: { branch?: string } = {}): OwnerPublishResult | ReviewerPublishResult {
    return g.sameRefs(() =>
      ref.participant.role === "owner" ? this.publishOwner(ref, payload, baseDir, opts) : this.publishReviewer(ref, payload, opts),
    );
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
    const unchanged = o.manifestUnchanged;
    if (unchanged !== undefined && unchanged !== true) issues.add("manifestUnchanged", `expected true (got: ${show(unchanged)}): leave it out otherwise`);
    if (unchanged === true && manifest) issues.add("manifestUnchanged", "not with a manifest: the manifest you send replaces the current one");
    // The Summary must describe the code it shows: new commits come with a manifest, or the owner says the current
    // one still holds. Nobody reads a "may be out of date" banner; a decision at publish time keeps it true.
    const described = r.manifests?.at(-1);
    const describedHead = described ? r.revisions.find((x) => x.n === described.revision)?.head : undefined;
    const newCommits = r.revisions.find((x) => x.n === publishedRevision(r))!.head !== headSha;
    if (!manifest && unchanged !== true && newCommits && describedHead && describedHead !== headSha) {
      issues.add(
        "manifest",
        `the code changed since your manifest (written for revision ${described!.revision}, ${shortSha(describedHead)}). Send an updated "manifest" ` +
          `(start from the one lr resume prints; keep the attention points that still hold word for word, so their answers stay), ` +
          `or "manifestUnchanged": true when its summary, components and symbols still describe the code you publish`,
      );
    }
    issues.throwIfAny();

    const publishedHead = r.revisions.find((x) => x.n === publishedRevision(r))!.head;
    if (headSha !== publishedHead && g.hasCommit(this.root, publishedHead) && g.isAncestor(this.root, headSha, publishedHead)) {
      throw new ReviewError(
        `The local branch ${branch} (${shortSha(headSha)}) is behind the published head (${shortSha(publishedHead)}): ` +
          `publishing now would move the review back. ${behindAdvice(publishedHead)}`,
        409,
      );
    }
    if (!manifest && !replies.length && publishedHead === headSha && branch === r.head) {
      const last = lastPublication(r);
      throw new ReviewError(
        `Nothing to publish: no manifest, no reply and no commit since publication ${pubs.length}` +
          `${last ? ` (revision ${last.revision}, ${shortSha(publishedHead)})` : ""}.`,
        409,
      );
    }

    let linked: string | null = null;
    if (branch !== r.head) {
      r = this.reviews.link(r.id, branch);
      linked = branch;
    }
    r = this.reviews.recordHead(r.id, headSha);
    const rev = r.revisions[r.revisions.length - 1]!;
    const data = manifest ? importMedia(manifest, baseDir, this.store.mediaDir(r.id)) : null;
    const actor = actorOf(ref.participant);
    const res = this.store.update(r.id, (rr) => {
      if (rr.state !== "open") throw new ReviewError(`Review #${rr.id} is closed.`, 409);
      return writeRound(rr, { author: actor, role: "author", verdict: "comment", body: message, revision: rev.n, manifest: data, replies, scope: publicationScope });
    });
    return { role: "owner", review: this.reviews.get(r.id), round: res.round, manifest: res.manifest, replies: replies.length, linked, warnings };
  }

  private ownerReplies(r: Review, o: Obj, headSha: string, issues: Issues): NewReply[] {
    const out: NewReply[] = [];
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

  private publishReviewer(ref: KeyRef, payload: unknown, opts: { branch?: string }): ReviewerPublishResult {
    const r = ref.review;
    const p = ref.participant;
    if (p.stopped) throw new ReviewError(`You are no longer reviewing this review (${STOP_LABEL[p.stopped.reason]}): your key now only accepts lr resume.`, 409);
    if (r.state !== "open") throw new ReviewError(`Review #${r.id} is closed: nothing to send.`, 409);
    if (opts.branch !== undefined) throw new ReviewError("--branch is for the owner only.");
    const mine = reviewerInfos(r).find((x) => x.pid === p.pid);
    if (mine && atRoundLimit(mine, r.maxRounds)) {
      throw new ReviewError("No review is asked of you for now: send nothing and end your turn. You will be notified if the human asks you to go on.", 409);
    }
    const o = payloadObject(payload);
    const issues = new Issues();
    issues.fields(o, "reviewer");

    const pubs = publications(r);
    let pub: Round | null = null;
    const n = o.publication;
    if (n === undefined) issues.add("publication", "required: the number of the owner's publication you reviewed (the one in your context)");
    else if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > pubs.length) {
      issues.add("publication", `unknown publication ${show(n)} (owner's publications: 1 to ${pubs.length}): use the one in your context (lr resume)`);
    } else pub = pubs[(n as number) - 1]!;
    if (o.verdict === undefined) issues.add("verdict", `required: ${VERDICTS.join(", ")}`);
    else if (!VERDICTS.includes(o.verdict as Verdict)) issues.add("verdict", `expected one of: ${VERDICTS.join(", ")} (got: ${show(o.verdict)})`);
    const body = issues.text(o, "body", "body", false)?.trim() ?? "";
    const checked = parseChecks(o.checks);
    for (const x of checked.issues) issues.add(x.path, x.message);
    const revision = pub?.revision ?? null;
    const reviewed = pub ? manifestOfPublication(r, pub) : null;
    const repro = parseReproduced(o.reproduced, reproducibleProofs(reviewed?.data));
    if (pub) for (const x of repro.issues) issues.add(x.path, x.message);
    const threads = this.reviewerComments(r, o, revision, reviewed, issues);
    const replies = this.reviewerReplies(r, p, o, issues);
    const attention = reviewerAnswers(o, reviewed?.data ?? null, pub !== null, issues);
    if (pub && attention && needsAnswers(o.verdict as Verdict)) {
      const points = reviewed?.data.attention ?? [];
      for (const i of unanswered(r, p.pid, reviewed?.data, attention.map(pointKey))) {
        const a = points[i]!;
        issues.add(
          "attention",
          `point ${i} (${pointLabel(a)}: "${clip(a.text)}") has no answer from you: add ` +
            `{"point": ${i}, "answer": "verified", "note": "what you checked"} (answer: ${ANSWER_SYNTAX.replace(/, (?=[^,]*$)/, " or ")})`,
        );
      }
    }
    if (pub && VERDICTS.includes(o.verdict as Verdict)) {
      const sent = (k: string) => (Array.isArray(o[k]) ? (o[k] as unknown[]) : []);
      const input = { newFix: sent("comments").some((c) => isObj(c) && c.kind === "fix"), empty: !sent("comments").length && !sent("replies").length && !sent("attention").length };
      for (const x of roundIssues(r, p, { verdict: o.verdict as Verdict, publication: n as number, latest: pubs.length, ...input, replies })) issues.add(x.path, x.message);
    }
    issues.throwIfAny();

    const actor = actorOf(p);
    const scope = pub!.scope;
    const res = this.store.update(r.id, (rr) => {
      if (rr.state !== "open") throw new ReviewError(`Review #${rr.id} is closed.`, 409);
      if (rr.participants.find((x) => x.pid === p.pid)?.stopped) throw new ReviewError("You are no longer reviewing this review.", 409);
      return writeRound(rr, {
        author: actor,
        role: "reviewer",
        verdict: o.verdict as Verdict,
        body,
        revision: revision!,
        publication: pub!.uid,
        threads,
        replies,
        attention: attention ?? [],
        checks: checked.checks,
        reproduced: repro.reproduced,
        ...(scope ? { scope } : {}),
      });
    });
    return { role: "reviewer", review: this.reviews.get(r.id), round: res.round, threads: res.threads, replies: replies.length };
  }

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

  private reviewerReplies(r: Review, me: Participant, o: Obj, issues: Issues): NewReply[] {
    const out: NewReply[] = [];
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

  startReviewing(ref: string, notify: Notify, name?: string, mission?: string): KeyRef {
    return g.sameRefs(() => {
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
    });
  }

  resume(key: string | undefined, notify?: Notify): KeyRef {
    return g.sameRefs(() => {
      const ref = this.key(key);
      if (ref.participant.role === "reviewer") markRun(this.store, ref.key, lastPublication(ref.review)?.uid);
      if (!notify) return ref;
      updateNotify(this.store, ref.key, notify);
      return this.key(ref.key);
    });
  }

  /** Records that the holder of this key has read the review as it is in ref. */
  seen(ref: KeyRef): void {
    markSeen(this.store, ref.key, ref.review);
  }

  stopReviewing(ref: KeyRef): KeyRef {
    if (ref.participant.role !== "reviewer") throw new ReviewError("stop-reviewing is for reviewers only: the owner abandons the review with lr close --key <key>.", 403);
    if (ref.participant.stopped) throw new ReviewError(`You already stopped reviewing this review (${STOP_LABEL[ref.participant.stopped.reason]}).`, 409);
    this.store.update(ref.review.id, (r) => {
      const p = r.participants.find((x) => x.pid === ref.participant.pid)!;
      p.stopped ??= { at: iso(), reason: "stopped" };
    });
    return this.key(ref.key);
  }

  /** The user said they will not review (on), or changed their mind (off). */
  autoApprove(ref: KeyRef, undo: boolean): Review {
    if (ref.participant.role !== "owner") throw new ReviewError("auto-approve is for the owner only, when the user says they will not review.", 403);
    if (ref.review.state !== "open") throw new ReviewError(`Review #${ref.review.id} is closed.`, 409);
    if (!!ref.review.autoApprove === !undo) throw new ReviewError(`Review #${ref.review.id} is already ${undo ? "waiting for the user's approval" : "auto-approved"}.`, 409);
    return this.reviews.setAutoApprove(ref.review.id, !undo);
  }

  close(ref: KeyRef, undo: boolean): Review {
    if (ref.participant.role !== "owner") throw new ReviewError("close is for the owner only: a reviewer who stops reviewing uses lr stop-reviewing.", 403);
    const want = undo ? "open" : "closed";
    if (ref.review.state === want) throw new ReviewError(`Review #${ref.review.id} is already ${undo ? "open" : "closed"}.`, 409);
    return this.reviews.setState(ref.review.id, want);
  }
}

const clip = (s: string, n = 60) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

function reviewerAnswers(o: Obj, m: Manifest | null, known: boolean, issues: Issues): AttentionReply[] | null {
  const before = issues.list.length;
  const points = m?.attention ?? [];
  const out: AttentionReply[] = [];
  const seen = new Set<number>();
  for (const [x, p] of issues.objects(o, "attention")) {
    issues.keys(x, p, ["point", "answer", "note"]);
    const i = x.point;
    let point: (typeof points)[number] | undefined;
    if (!Number.isInteger(i) || (i as number) < 0) issues.add(`${p}.point`, `expected the index of an attention point in the manifest, starting at 0 (got: ${show(i)})`);
    else if (known && !(point = points[i as number])) {
      issues.add(`${p}.point`, points.length ? `no attention point ${i} in the manifest you reviewed (points 0 to ${points.length - 1})` : "the manifest you reviewed has no attention point");
    } else if (point && !takesAnswer(point)) {
      issues.add(`${p}.point`, `point ${i} is an owner's note: it takes no answer (answer only decisions and risks)`);
      point = undefined;
    } else if (seen.has(i as number)) issues.add(`${p}.point`, `point ${i} is already answered in this round`);
    else seen.add(i as number);
    if (x.answer === undefined) issues.add(`${p}.answer`, `required: ${ANSWER_SYNTAX}`);
    else if (!ATTENTION_ANSWERS.includes(x.answer as AttentionAnswer)) issues.add(`${p}.answer`, `expected one of: ${ANSWER_SYNTAX} (got: ${show(x.answer)})`);
    const note = issues.text(x, "note", `${p}.note`, false)?.trim();
    if (note && note.length > NOTE_MAX) issues.add(`${p}.note`, `expected at most ${NOTE_MAX} characters (got ${note.length})`);
    if (point && ATTENTION_ANSWERS.includes(x.answer as AttentionAnswer)) {
      out.push({ ...replyId(point), answer: x.answer as AttentionAnswer, ...(note ? { note } : {}) });
    }
  }
  return issues.list.length === before ? out : null;
}

export function behindAdvice(publishedHead: string): string {
  return (
    `To catch up with the published head: git merge --ff-only ${publishedHead}. ` +
    "To undo a published commit: catch up first, then git revert <commit sha> and lr publish " +
    "(without rewriting history). git pull also works if the branch tracks an up-to-date remote."
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function prBody(r: Review, s: ReviewSummary): string {
  const m = r.manifests.at(-1)?.data;
  const parts: string[] = [];
  if (r.description) parts.push(r.description);
  if (m?.summary?.trim()) parts.push(m.summary.trim());
  // Owner's notes are about the review itself (parallel branches, machine load): they stay out of the PR.
  const refs = (a: ManifestAttention) => (a.refs?.length ? ` (${a.refs.map((x) => `\`${x}\``).join(", ")})` : "");
  const decisions = (m?.attention ?? []).filter((a) => kindOf(a) === "decision");
  if (decisions.length) {
    parts.push(`### Decisions\n\n${decisions.map((a) => `- ${a.text.trim()}${a.choice ? ` **Chosen: ${a.choice}.**` : ""}${refs(a)}`).join("\n")}`);
  }
  const risks = (m?.attention ?? []).filter((a) => kindOf(a) === "risk");
  if (risks.length) {
    parts.push(`### Attention points\n\n${risks.map((a) => `- **${cap(ATTENTION_LABEL[a.level ?? "risk"])}**: ${a.text.trim()}${refs(a)}`).join("\n")}`);
  }
  const n = s.round;
  const resolved = s.counts.resolved;
  parts.push(
    `---\nReviewed locally with LoopReview: ${n} publication${n === 1 ? "" : "s"}, ${resolved} thread${resolved === 1 ? "" : "s"} resolved` +
      (s.approvedBy.length ? `, approved by ${s.approvedBy.join(", ")}.` : ".") +
      (r.autoApprove && humanVerdict(r)?.verdict !== "approve" ? " Auto-approved: the user did not review it." : ""),
  );
  return parts.join("\n\n");
}
export const STOP_LABEL = { stopped: "stop requested", unreachable: "unreachable", relaunched: "reviewers relaunched by the human", removed: "removed by the human" } as const;
