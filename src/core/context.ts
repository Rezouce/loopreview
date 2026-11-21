import { displayName, lastPublication, onLastPublication, ownerOf, publications } from "./approval.ts";
import { ACTION_LABEL, KIND_LABEL, langOf, lineLabel, VERDICT_LABEL } from "./feedback.ts";
import { notifyLabel, type KeyRef } from "./keys.ts";
import { formatTarget, targetExists, targetLabel } from "./manifest.ts";
import type { ReviewerInfo, ReviewSummary, ReviewType, Round, Thread, ThreadStatus } from "./model.ts";
import type { Reviews } from "./reviews.ts";
import { behindAdvice, STOP_LABEL } from "./agents.ts";

/**
 * Everything a participant needs to know, in a single message (lr start-reviewing, lr resume): the
 * review's state, the manifest, the published revision and the git commands to read it, unresolved
 * threads, what happened since their last round, and the next expected command.
 */

const STATUS_LABEL: Record<ThreadStatus, string> = { open: "open", fixed: "fixed according to the owner", disputed: "disputed", resolved: "resolved" };
const short = (sha: string) => sha.slice(0, 8);
const fence = (s: string) => (s.includes("```") ? "~~~~" : "```");
/** The Markdown of a round, with its headings moved down two levels to fit under a section. */
const demote = (md: string) => md.replace(/^(#{1,4}) /gm, "##$1 ");

export interface ContextThread {
  id: string;
  kind: Thread["kind"];
  status: ThreadStatus;
  author: string;
  /** Thread opened by the participant of this context: only they (or a human) resolve or reopen it. */
  mine: boolean;
  /** The latest published comment is the owner's: they replied, the thread waits for the reviewer. */
  answered: boolean;
  target?: string;
  label?: string;
  path: string;
  side: Thread["side"];
  line: number;
  endLine: number;
  outdated: boolean;
  missing: boolean;
  snippet: Thread["snippet"];
  comments: { author: string; body: string; action?: string; fixedIn?: string; suggestion?: string; at: string }[];
}

/** A reviewer as the context describes it. */
export interface ContextReviewer {
  pid: string;
  name: string;
  state: ReviewerInfo["state"];
  counted: boolean;
  verdict: ReviewerInfo["verdict"];
  /** `--mission` given at join (null: the whole branch). */
  mission: string | null;
  /**
   * Owner's context only: the command that relaunches this reviewer as a new subagent, for an
   * active reviewer on `--notify owner` whose key is on this machine (null otherwise).
   */
  relaunch: string | null;
}

/** What a reviewer without `--mission` does. */
export const NO_MISSION = "No mission given: review the whole branch (correctness, tests, the manifest's claims).";

export interface ContextData {
  review: { id: number; uid: string; title: string; description: string; head: string; base: string; state: string };
  /** `mission`: the reviewer's `--mission` (null without one, and always for the owner). */
  you: { role: "owner" | "reviewer"; name: string; pid: string; key: string; notify: string; stopped: string | null; mission: string | null };
  reviewers: ContextReviewer[];
  summary: ReviewSummary;
  manifest: { version: number; revision: number; data: unknown } | null;
  /** The owner's latest publication: its number (to send back in `publication`), its revision and its scope. */
  published: {
    publication: number;
    review: ReviewType;
    revision: number;
    head: string;
    mergeBase: string;
    lastReviewed: { revision: number; head: string } | null;
    commands: string[];
  };
  missingCommits: string | null;
  threads: ContextThread[];
  /** Owner: rounds received since their last publication. Reviewer: the owner's publications since their last round. */
  rounds: { author: string; role: Round["role"]; verdict: Round["verdict"]; publication: number | null; revision: number; at: string; markdown: string }[];
  next: { text: string; command: string | null; file: string | null; example: unknown };
}

export interface AgentContext {
  markdown: string;
  data: ContextData;
}

export function buildContext(reviews: Reviews, ref: KeyRef): AgentContext {
  const r = ref.review;
  const p = ref.participant;
  const s = reviews.summary(r);
  const rev = r.revisions.find((x) => x.n === s.published) ?? r.revisions.at(-1)!;
  const mine = r.rounds.filter((x) => x.author.pid === p.pid);
  const myLast = p.role === "reviewer" ? mine.filter((x) => x.role === "reviewer").at(-1) : undefined;
  const lastRev = myLast ? r.revisions.find((x) => x.n === myLast.revision) : undefined;
  const lastReviewed = lastRev && lastRev.head !== rev.head ? { revision: lastRev.n, head: lastRev.head } : null;
  const commands = [
    `git diff ${rev.base}..${rev.head}`,
    ...(lastReviewed ? [`git diff ${lastReviewed.head}..${rev.head}`] : []),
    `git log --oneline ${rev.base}..${rev.head}`,
    `git show ${rev.head}:<path>`,
  ];

  const manifest = r.manifests.at(-1) ?? null;
  const owner = ownerOf(r);
  const place = reviews.placer(r, rev.n);
  const threads: ContextThread[] = r.threads
    .filter((t) => !t.draft && t.status !== "resolved")
    .map((t) => {
      const pos = place(t);
      return {
        id: `T${t.id}`,
        kind: t.kind,
        status: t.status,
        author: displayName(r, t.author),
        mine: t.author.pid === p.pid,
        answered: !!owner && t.comments.filter((c) => !c.draft).at(-1)?.author.pid === owner.pid,
        ...(t.target ? { target: formatTarget(t.target), label: targetLabel(t.target, manifest?.data) } : {}),
        path: pos.path,
        side: pos.side,
        line: pos.start,
        endLine: pos.end,
        outdated: pos.outdated,
        // A target missing from the current manifest; for code, the position is enough.
        missing: t.target ? !targetExists(manifest?.data, t.target) : false,
        snippet: t.snippet,
        comments: t.comments
          .filter((c) => !c.draft)
          .map((c) => ({
            author: displayName(r, c.author),
            body: c.body,
            ...(c.action ? { action: c.action } : {}),
            ...(c.fixedIn ? { fixedIn: c.fixedIn } : {}),
            ...(c.suggestion !== undefined ? { suggestion: c.suggestion } : {}),
            at: c.at,
          })),
      };
    });

  // Owner: rounds received since their last publication. Reviewer: publications since their last round.
  const pubs = publications(r);
  let rounds: Round[];
  if (p.role === "owner") {
    const last = lastPublication(r);
    const from = last ? r.rounds.indexOf(last) : -1;
    rounds = r.rounds.filter((x, i) => i > from && x.role === "reviewer");
  } else {
    const from = myLast ? r.rounds.indexOf(myLast) : -1;
    rounds = pubs.filter((x) => r.rounds.indexOf(x) > from);
  }
  const roundItems = rounds.map((x) => ({
    author: displayName(r, x.author),
    role: x.role,
    verdict: x.verdict,
    publication: x.role === "author" && pubs.includes(x) ? pubs.indexOf(x) + 1 : null,
    revision: x.revision,
    at: x.at,
    markdown: reviews.feedback(r, x),
  }));

  const published = {
    publication: pubs.length,
    review: (lastPublication(r)?.scope === "architecture" ? "architecture" : "code") as ReviewType,
    revision: rev.n,
    head: rev.head,
    mergeBase: rev.base,
    lastReviewed,
    commands,
  };
  // Ephemeral reviewers relaunched by this owner: their keys are on this machine, with the `owner` contact.
  const relayed = new Map<string, string>();
  const ranFor = new Map<string, string | undefined>();
  if (p.role === "owner") {
    for (const [key, local] of Object.entries(reviews.store.readLocal().keys)) {
      if (local.review === r.uid && local.notify.kind === "owner") {
        relayed.set(local.pid, key);
        ranFor.set(local.pid, local.ranFor);
      }
    }
  }
  const reviewers: ContextReviewer[] = s.reviewers.map((x) => {
    const key = x.state === "active" ? relayed.get(x.pid) : undefined;
    return { pid: x.pid, name: x.name, state: x.state, counted: x.counted, verdict: x.verdict, mission: x.mission, relaunch: key ? `lr resume --key ${key}` : null };
  });
  // Ephemeral reviewers with no run and no round for the latest publication: they ended their turn
  // after their last round, and nobody but the owner wakes them. One that joined or was resumed
  // since that publication is running (or ran) for it: relaunching it would duplicate its round.
  const latest = lastPublication(r);
  const joinedAt = new Map(r.participants.map((x) => [x.pid, x.joinedAt]));
  const ranForLatest = (pid: string) => {
    const mark = ranFor.get(pid);
    return mark !== undefined ? mark === latest?.uid : (joinedAt.get(pid) ?? "") >= (latest?.at ?? "");
  };
  const waiting = reviewers.filter((v) => v.relaunch && v.counted && v.verdict === null);
  const toRelaunch = waiting.filter((v) => !ranForLatest(v.pid));
  // Running for the latest publication, as far as lr knows: its subagent may also have ended
  // without a round (an error, an interruption), which only the owner can see.
  const running = waiting.filter((v) => ranForLatest(v.pid));
  const next =
    p.role === "owner"
      ? ownerNext(ref, s, threads, published.review, published.publication, toRelaunch, running)
      : reviewerNext(ref, threads, published.publication, mine.some((x) => x.role === "reviewer" && onLastPublication(r, x)));
  const data: ContextData = {
    review: { id: r.id, uid: r.uid, title: r.title, description: r.description, head: r.head, base: r.base, state: r.state },
    you: {
      role: p.role,
      name: p.name,
      pid: p.pid,
      key: ref.key,
      notify: notifyLabel(ref.local.notify),
      stopped: p.stopped ? STOP_LABEL[p.stopped.reason] : null,
      mission: p.role === "reviewer" ? (p.mission ?? null) : null,
    },
    reviewers,
    summary: s,
    manifest: manifest ? { version: manifest.n, revision: manifest.revision, data: manifest.data } : null,
    published,
    missingCommits: reviews.missingCommits(r),
    threads,
    rounds: roundItems,
    next,
  };
  return { markdown: renderContext(data), data };
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const stateOf = (v: ContextReviewer) => `${v.state === "active" ? "active" : STOP_LABEL[v.state]}${v.counted ? "" : ", no longer counted"}`;
const verdictOf = (v: ContextReviewer) => (v.verdict ? VERDICT_LABEL[v.verdict].toLowerCase() : "no verdict on the latest publication");

/** A reviewer on one line (header of a reviewer's context). */
function verdictLabel(v: ContextReviewer) {
  return `${v.name} (${stateOf(v)}, ${verdictOf(v)}${v.mission ? `; mission: ${oneLine(v.mission)}` : ""})`;
}

/** Owner's context: each reviewer, its mission, and how to relaunch the ephemeral ones. */
function reviewersSection(d: ContextData, o: string[]) {
  o.push("", `## Reviewers (${d.reviewers.length})`, "");
  if (!d.reviewers.length) {
    o.push("None.");
    return;
  }
  for (const v of d.reviewers) {
    o.push(`- **${v.name}** · ${stateOf(v)} · ${verdictOf(v)}`);
    o.push(`  Mission: ${v.mission ? oneLine(v.mission) : "none (the whole branch)"}`);
    if (v.relaunch) o.push(`  Relaunch: \`${v.relaunch}\``);
  }
  if (d.reviewers.some((v) => v.relaunch)) {
    o.push(
      "",
      "Ephemeral reviewers (--notify owner): to relaunch one, start a new subagent with its relaunch command and give it its mission word for word.",
    );
  }
}

function renderContext(d: ContextData): string {
  const s = d.summary;
  const o: string[] = [];
  o.push(`# LoopReview · review #${d.review.id}: ${d.review.title}`, "");
  o.push(`- Review: #${d.review.id} · uid ${d.review.uid} · ${d.review.head} → ${d.review.base} · ${d.review.state === "open" ? "open" : "closed"}`);
  o.push(`- You: ${d.you.role} "${d.you.name}"${d.you.stopped ? ` (no longer reviewing: ${d.you.stopped})` : ""} · key \`${d.you.key}\``);
  o.push(`- Contact: ${d.you.notify}`);
  o.push(
    `- Publications: ${s.round}/${s.maxRounds} · latest: publication ${d.published.publication} (${d.published.review} review), ` +
      `revision ${d.published.revision} (${short(d.published.head)})`,
  );
  o.push(`- Ready for PR: ${s.readyForPr ? "yes" : `no (${s.notReady})`}`);
  o.push(`- Human decision: ${s.needsHuman ?? "none"}`);
  if (d.you.role === "reviewer") o.push(`- Reviewers: ${d.reviewers.length ? d.reviewers.map(verdictLabel).join("; ") : "none"}`);
  o.push(`- Unpublished commits: ${s.unpublishedCommits}`);
  if (d.missingCommits) o.push(`- ${d.missingCommits}`);
  if (d.review.description) o.push("", d.review.description);
  if (d.you.role === "reviewer") o.push("", "## Your mission", "", d.you.mission ?? NO_MISSION);
  else reviewersSection(d, o);

  o.push("", `## Manifest`);
  if (d.manifest) {
    const json = JSON.stringify(d.manifest.data, null, 2);
    o.push("", `Version ${d.manifest.version}, sent at revision ${d.manifest.revision}.`, "", `${fence(json)}json`, json, fence(json));
  } else o.push("", "No manifest.");

  o.push("", `## Code to review: publication ${d.published.publication}, revision ${d.published.revision}`, "");
  o.push("Read the code of the published revision with git, not in a working copy (it may be on another commit):", "");
  const notes = [
    "the whole diff of the review",
    ...(d.published.lastReviewed ? [`what changed since your last round (revision ${d.published.lastReviewed.revision})`] : []),
    "the published commits",
    "a file at this revision",
  ];
  o.push("```sh", ...d.published.commands.map((c, i) => `${c}   # ${notes[i]}`), "```");

  o.push("", `## Unresolved threads (${d.threads.length})`);
  if (!d.threads.length) o.push("", "None.");
  for (const t of d.threads) {
    const where = t.label ?? `${t.path} ${lineLabel({ start: t.line, end: t.endLine, side: t.side })}`;
    o.push("", `### ${t.id} · ${where} · ${KIND_LABEL[t.kind]}${t.kind === "fix" ? " (blocking)" : ""} · ${STATUS_LABEL[t.status]}`);
    if (t.target) o.push(`Target: \`${t.target}\``);
    if (t.outdated) o.push("_Code changed since: the snippet is the one from when the thread was anchored._");
    if (t.snippet.length) {
      const code = t.snippet.map((x) => x.text).join("\n");
      o.push(`${fence(code)}${langOf(t.path)}`, code, fence(code));
    }
    for (const c of t.comments) {
      const action = c.action ? ` [${ACTION_LABEL[c.action as keyof typeof ACTION_LABEL]}${c.fixedIn ? ` in ${short(c.fixedIn)}` : ""}]` : "";
      o.push(`- **${c.author}**${action}: ${c.body.replace(/\n/g, "\n  ")}`);
      if (c.suggestion !== undefined) o.push(`  Proposed change:`, `  ${fence(c.suggestion)}`, ...c.suggestion.split("\n").map((l) => `  ${l}`), `  ${fence(c.suggestion)}`);
    }
  }

  const title = d.you.role === "owner" ? "Rounds received since your last publication" : "Owner publications since your last round";
  o.push("", `## ${title} (${d.rounds.length})`);
  if (!d.rounds.length) o.push("", "None.");
  for (const x of d.rounds) o.push("", demote(x.markdown).trimEnd());

  o.push("", "## Next step", "", d.next.text);
  if (d.next.example !== null) {
    const json = JSON.stringify(d.next.example, null, 2);
    o.push("", `Example ${d.next.file}:`, "", "```json", json, "```");
  }
  if (d.next.command) o.push("", "```sh", d.next.command, "```");
  return o.join("\n") + "\n";
}

/** Example manifest: take the current manifest and change what is needed. */
const manifestExample = (review: ReviewType) =>
  review === "code"
    ? {
        version: 1,
        review: "code",
        summary: "The current manifest above, updated for the code.",
        components: ["… (those of the current manifest)"],
        symbols: [
          {
            path: "src/file.ts", name: "myFunction", line: 12, endLine: 40, summary: "What it does.",
            tests: [{ path: "tests/file.test.ts", name: "test name", line: 5, endLine: 20, explanation: "What it checks." }],
          },
        ],
      }
    : { version: 1, review: "architecture", summary: "The current manifest above, fixed.", components: ["… (fixed)"] };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** For ephemeral reviewers started for the latest publication: what to do if their subagent died. */
function stalledHint(publication: number, running: ContextReviewer[]): string {
  if (!running.length) return "";
  const list = running.map((v) => `"${v.name}": \`${v.relaunch}\``).join("; ");
  return ` If the subagent of an ephemeral reviewer ended without sending its round on publication ${publication}, relaunch it once more, with its mission: ${list}.`;
}

/** Next step when ephemeral reviewers wait to be relaunched on the latest publication. */
function relaunchNext(publication: number, toRelaunch: ContextReviewer[]): ContextData["next"] {
  const list = toRelaunch.map((v) => `"${v.name}": \`${v.relaunch}\` (mission: ${v.mission ?? "none, the whole branch"})`).join("; ");
  return {
    text:
      `${plural(toRelaunch.length, "ephemeral reviewer has", "ephemeral reviewers have")} not reviewed publication ${publication} yet, ` +
      `and nothing wakes them: relaunch each one as a new subagent with its command and its mission word for word: ${list}.`,
    command: toRelaunch[0]!.relaunch,
    file: null,
    example: null,
  };
}

function ownerNext(
  ref: KeyRef,
  s: ReviewSummary,
  threads: ContextThread[],
  review: ReviewType,
  publication: number,
  toRelaunch: ContextReviewer[],
  running: ContextReviewer[],
): ContextData["next"] {
  const k = ref.key;
  const r = ref.review;
  const arch = review === "architecture";
  if (r.state !== "open") return { text: "The review is closed. To reopen it:", command: `lr close --key ${k} --undo`, file: null, example: null };
  if (s.branchBehind) {
    const head = r.revisions.find((x) => x.n === s.published)!.head;
    return {
      text:
        `The local branch ${r.head} is behind the published head: nothing is lost, but lr publish and lr create-pr refuse it. ` +
        `${behindAdvice(head)} To catch up:`,
      command: `git merge --ff-only ${head}`,
      file: null,
      example: null,
    };
  }
  if (s.readyForPr) return { text: "The review is ready for the PR. Create it (the branch must be pushed):", command: `lr create-pr --key ${k}`, file: null, example: null };
  if (s.needsHuman) {
    return {
      text: `Human decision needed: ${s.needsHuman}. Do not start anything: the human decides in the web UI (lr serve). To check the state afterwards:`,
      command: `lr resume --key ${k}`,
      file: null,
      example: null,
    };
  }
  // To handle: the open threads the owner has not replied to yet (an answered question waits for the reviewer).
  const toAnswer = threads.filter((t) => t.status === "open" && !t.answered);
  const counted = s.reviewers.filter((x) => x.counted);
  const archApproved = arch && counted.length > 0 && counted.every((x) => x.verdict === "approve");
  const replies = toAnswer.slice(0, 3).map((t, i) =>
      i === 0
        ? arch
          ? { thread: t.id, action: "fixed", body: "What changed in the manifest." }
          : { thread: t.id, action: "fixed", commit: "<sha of the fix>", body: "What was fixed." }
        : i === 1
          ? { thread: t.id, action: "dispute", body: "Why this should not be fixed." }
          : { thread: t.id, body: "Answer to the question." },
    );
  if (toAnswer.length && !archApproved) {
    return {
      text: arch
        ? "Architecture review: handle each open thread (fix the manifest, dispute it and explain why, or reply), " +
          "then republish the fixed architecture in a single call, with the full manifest (review: \"architecture\"):"
        : "Handle each open thread: fix and commit, or dispute it and explain why, or answer a question. " +
          "Then publish everything in a single call (your commits are published with it):",
      command: `lr publish --key ${k} --file reply.json`,
      file: "reply.json",
      example: arch
        ? { manifest: manifestExample("architecture"), replies, message: "Architecture fixed." }
        : { replies, message: "What this publication contains." },
    };
  }
  if (!s.reviewers.some((x) => x.counted && x.state === "active")) {
    return {
      text:
        "No active reviewer: start one or more (subagents), each with its own command. An ephemeral subagent uses --notify owner; " +
        "--mission \"<text>\" gives a reviewer the focus the user asked for.",
      command: `lr start-reviewing ${r.uid} --notify owner`,
      file: null,
      example: null,
    };
  }
  if (arch) {
    if (archApproved) {
      return {
        text:
          "The architecture is approved. Implement it and commit, then publish the code review: a manifest with " +
          "review: \"code\" (the current manifest, with the symbols and their tests). Without this manifest, " +
          "a publication would ask for another architecture review.",
        command: `lr publish --key ${k} --file code.json`,
        file: "code.json",
        example: {
          manifest: manifestExample("code"),
          ...(toAnswer.length ? { replies: replies.map((x) => ({ thread: x.thread, body: "Reply." })) } : {}),
          message: "The code of the approved architecture.",
        },
      };
    }
    if (counted.some((x) => x.verdict === "changes")) {
      return {
        text: "Architecture changes are requested: fix the manifest, then republish the architecture (review: \"architecture\"):",
        command: `lr publish --key ${k} --file architecture.json`,
        file: "architecture.json",
        example: { manifest: manifestExample("architecture"), message: "Architecture fixed." },
      };
    }
    if (toRelaunch.length) return relaunchNext(publication, toRelaunch);
    return {
      text:
        "Architecture review in progress: wait for the reviewers' rounds (you will be notified). You can keep coding: " +
        "your commits are not reviewed until the code is published (review: \"code\")." + stalledHint(publication, running) +
        " If you hear nothing, the full state is here:",
      command: `lr resume --key ${k}`,
      file: null,
      example: null,
    };
  }
  if (s.unpublishedCommits || s.publishedHeadLost) {
    return {
      text: s.publishedHeadLost
        ? "The branch no longer contains the published head (reset or rebase): what the reviewers read is no longer what the PR would contain. Publish the current state:"
        : `${s.unpublishedCommits} unpublished commit(s): the reviewers do not see them. Publish them when they are ready:`,
      command: `lr publish --key ${k} --file publication.json`,
      file: "publication.json",
      example: { message: "What this publication contains." },
    };
  }
  if (toRelaunch.length) return relaunchNext(publication, toRelaunch);
  return {
    text: `Wait for the reviewers' rounds: you will be notified on your contact.${stalledHint(publication, running)} If you hear nothing, the full state is here:`,
    command: `lr resume --key ${k}`,
    file: null,
    example: null,
  };
}

function reviewerNext(ref: KeyRef, threads: ContextThread[], publication: number, reviewed: boolean): ContextData["next"] {
  const k = ref.key;
  if (ref.participant.stopped) return { text: "You are no longer reviewing this review: your key now only accepts lr resume.", command: null, file: null, example: null };
  if (ref.review.state !== "open") return { text: "The review is closed: nothing to review.", command: null, file: null, example: null };
  if (reviewed) {
    return {
      text:
        ref.local.notify.kind === "owner"
          ? `Your round on publication ${publication} is sent. End your turn: you are an ephemeral reviewer (--notify owner), ` +
            `and the owner relaunches a subagent with lr resume at its next publication. To stop reviewing: lr stop-reviewing --key ${k}.`
          : `Your round on publication ${publication} is sent. Wait for the owner's next publication (you will be notified), ` +
            `or check the state with lr resume. To stop reviewing: lr stop-reviewing --key ${k}.`,
      command: `lr resume --key ${k}`,
      file: null,
      example: null,
    };
  }
  // Only your own threads can be resolved or reopened: the example suggests no others.
  const mine = threads.filter((t) => t.mine && (t.status === "fixed" || t.status === "disputed"));
  const replies = mine
    .slice(0, 2)
    .map((t, i) => (i === 0 ? { thread: t.id, action: "resolve", body: "The fix is right." } : { thread: t.id, action: "reopen", body: "Still there: …" }));
  return {
    text:
      `Review publication ${publication} (git commands above), then send your whole round in a single call. ` +
      "`publication` is the one in this context: your lines and targets refer to it. `verdict`: approve, changes or comment " +
      "(approve only on the latest publication). `kind`: fix (blocking), suggest, question. " +
      "A finding with no known code line (UI test, performance measure) goes on `\"target\": \"@review\"`, the whole review. " +
      "You only resolve (resolve) or reopen (reopen) your own threads; a plain reply works on any thread.",
    command: `lr publish --key ${k} --file round.json`,
    file: "round.json",
    example: {
      publication,
      verdict: "changes",
      body: "Summary of your round.",
      comments: [
        { path: "src/file.ts", line: 12, endLine: 14, kind: "fix", body: "What is wrong and why." },
        { target: "@summary", kind: "question", body: "Question about the manifest." },
        { target: "@review", kind: "fix", body: "A bug found while testing, with no known code line: how to reproduce it." },
      ],
      ...(replies.length ? { replies } : {}),
    },
  };
}
