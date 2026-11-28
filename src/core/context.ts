import {
  atRoundLimit, displayName, humanVerdict, isHuman, lastPublication, onLastPublication, orphanFixes, publications, ROUND_LIMIT_REACHED, voidedApproval,
  type OrphanReason,
} from "./approval.ts";
import { ACTION_LABEL, KIND_LABEL, langOf, lineLabel, VERDICT_LABEL } from "./feedback.ts";
import { notifyLabel, seenMark, type KeyRef } from "./keys.ts";
import { reviewUrl } from "./projects.ts";
import { formatTarget, pointLabel, targetExists, targetLabel } from "./manifest.ts";
import { withImagePaths } from "./mediaref.ts";
import { checksLine, proofsOf, proofState } from "./proofs.ts";
import { evidenceCount, kindOf as diagramKind, owesEvidence, unprovenParts } from "./diagrams.ts";
import type { AttentionPointView, DiagramKind, ProofKind, ReviewerInfo, ReviewSummary, ReviewType, Round, Thread, ThreadStatus } from "./model.ts";
import type { Reviews } from "./reviews.ts";
import { behindAdvice, STOP_LABEL } from "./agents.ts";
import { ANSWER_LABEL, attentionPoints, manifestOfPublication } from "./attention.ts";
import { ownerAnswered, waitingFor } from "./turn.ts";
import { fence, oneLine, plural, shortSha } from "./text.ts";

const STATUS_LABEL: Record<ThreadStatus, string> = { open: "open", fixed: "fixed according to the owner", disputed: "disputed", resolved: "resolved" };
const demote = (md: string) => md.replace(/^(#{1,4}) /gm, "##$1 ");

export interface ContextThread {
  id: string;
  kind: Thread["kind"];
  status: ThreadStatus;
  author: string;
  mine: boolean;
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

export interface ContextReviewer {
  pid: string;
  name: string;
  state: ReviewerInfo["state"];
  counted: boolean;
  verdict: ReviewerInfo["verdict"];
  /** Only in the owner's context: the reviewers are not told the round limit. */
  rounds?: number;
  mission: string | null;
  relaunch: string | null;
}

/** The summary as the reviewers see it: without the round limit. */
export type ContextSummary = Omit<ReviewSummary, "maxRounds" | "reviewers"> & {
  maxRounds?: number;
  reviewers: (Omit<ReviewerInfo, "rounds"> & { rounds?: number })[];
};

export function withoutRoundLimit(s: ReviewSummary): ContextSummary {
  const { maxRounds: _m, reviewers, ...rest } = s;
  const needsHuman = s.needsHuman?.startsWith(ROUND_LIMIT_REACHED) ? "the human decides how the review goes on" : s.needsHuman;
  return { ...rest, needsHuman, reviewers: reviewers.map(({ rounds: _r, ...x }) => x) };
}

const NOTHING_NEW =
  "Nothing new since your last call with this key. If a notification woke you, it is about something you already handled " +
  "(notifications sent while you were busy arrive late): if you already did what follows, end your turn with one short line, " +
  "and keep your contact working: the human can still comment. Otherwise:";

const NO_MISSION = "No mission given: review the whole branch (correctness, tests, the manifest's claims).";

export interface ContextData {
  review: { id: number; uid: string; title: string; description: string; head: string; base: string; state: string; url: string };
  you: { role: "owner" | "reviewer"; name: string; pid: string; key: string; notify: string; stopped: string | null; mission: string | null };
  /** true: nothing happened since the last call with this key; null: no earlier command recorded. */
  unchanged: boolean | null;
  reviewers: ContextReviewer[];
  summary: ContextSummary;
  manifest: { version: number; revision: number; data: unknown } | null;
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
  attention: AttentionPointView[];
  toAnswer: number[];
  /** The owner's proofs on the latest publication (ADR 0032), with who reproduced each. */
  proofs: ContextProof[];
  /** The diagrams of the latest publication, to check against the code (ADR 0033). */
  diagrams: ContextDiagram[];
  /** The project checks the owner reported, on one line ("✓ typecheck  ✓ build"), or null. */
  projectChecks: string | null;
  threads: ContextThread[];
  rounds: { author: string; role: Round["role"]; verdict: Round["verdict"]; publication: number | null; revision: number; at: string; markdown: string }[];
  next: { text: string; command: string | null; file: string | null; example: unknown };
}

export interface ContextProof {
  id: string;
  kind: ProofKind;
  title: string;
  /** Where a comment on it goes: `@proof:<id>`, or `@media:<id>` for a media item no proof refers to. */
  target: string;
  reproducedBy: string[];
  failedBy: string[];
  /** Threads on the proof not resolved yet. */
  challenged: number[];
  /** The viewer (a reviewer) already said how it went, for this title. */
  yours: "reproduced" | "failed" | null;
}

export interface ContextDiagram {
  id: string;
  title: string;
  kind: DiagramKind;
  /** Where a comment on the whole diagram goes: `@diagram:<id>`. */
  target: string;
  /** Parts the branch adds or changes with no proof or test; null when the review owes no evidence or the diagram has no change. */
  unproven: string[] | null;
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
  const place = reviews.placer(r, rev.n);
  const media = reviews.mediaPath(r);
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
        answered: ownerAnswered(r, t),
        ...(t.target ? { target: formatTarget(t.target), label: targetLabel(t.target, manifest?.data) } : {}),
        path: pos.path,
        side: pos.side,
        line: pos.start,
        endLine: pos.end,
        outdated: pos.outdated,
        missing: t.target ? !targetExists(manifest?.data, t.target) : false,
        snippet: t.snippet,
        comments: t.comments
          .filter((c) => !c.draft)
          .map((c) => ({
            author: displayName(r, c.author),
            body: withImagePaths(c.body, media),
            ...(c.action ? { action: c.action } : {}),
            ...(c.fixedIn ? { fixedIn: c.fixedIn } : {}),
            ...(c.suggestion !== undefined ? { suggestion: c.suggestion } : {}),
            at: c.at,
          })),
      };
    });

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
    return { pid: x.pid, name: x.name, state: x.state, counted: x.counted, verdict: x.verdict, rounds: x.rounds, mission: x.mission, relaunch: key ? `lr resume --key ${key}` : null };
  });
  const latest = lastPublication(r);
  const publishedManifest = latest ? manifestOfPublication(r, latest) : manifest;
  const attention = attentionPoints(r, publishedManifest?.data);
  const proofs: ContextProof[] = proofsOf(publishedManifest?.data).map((x) => {
      const st = proofState(x, r.rounds, r.threads, r.participants);
      const mine = r.rounds.filter((y) => y.author.pid === p.pid).flatMap((y) => y.reproduced ?? []).filter((y) => y.id === x.id && y.title === x.title).at(-1);
      return {
        id: x.id,
        kind: x.kind,
        title: x.title,
        target: formatTarget(x.target),
        reproducedBy: st.reproducedBy.map((y) => y.name),
        failedBy: st.failedBy.map((y) => y.name),
        challenged: st.challenged,
        yours: p.role === "reviewer" ? (mine?.result ?? null) : null,
      };
    });
  const pm = publishedManifest?.data;
  const diagrams: ContextDiagram[] = (pm?.diagrams ?? []).map((x) => ({
    id: x.id,
    title: x.title,
    kind: diagramKind(x),
    target: formatTarget({ type: "diagram", id: x.id }),
    unproven: pm && owesEvidence(pm) && evidenceCount(pm, x).changed ? unprovenParts(pm, x) : null,
  }));
  const projectChecks = publishedManifest?.data.checks?.length ? checksLine(publishedManifest.data.checks) : null;
  const toAnswer = p.role === "reviewer" ? attention.filter((a) => a.kind !== "note" && !a.answers.some((x) => x.pid === p.pid)).map((a) => a.index) : [];
  const joinedAt = new Map(r.participants.map((x) => [x.pid, x.joinedAt]));
  const ranForLatest = (pid: string) => {
    const mark = ranFor.get(pid);
    return mark !== undefined ? mark === latest?.uid : (joinedAt.get(pid) ?? "") >= (latest?.at ?? "");
  };
  const waiting = reviewers.filter((v) => v.relaunch && v.counted && v.verdict === null && !atRoundLimit({ rounds: v.rounds ?? 0 }, r.maxRounds));
  const toRelaunch = waiting.filter((v) => !ranForLatest(v.pid));
  const running = waiting.filter((v) => ranForLatest(v.pid));
  const toHandle = new Set(waitingFor(r, p).map((t) => `T${t.id}`));
  const waits = threads.filter((t) => toHandle.has(t.id));
  const unchanged = ref.local.seen === undefined ? null : ref.local.seen === seenMark(r);
  const found =
    p.role === "owner"
      ? withOrphanFixes(ref, s, ownerNext(ref, s, waits, published.review, published.publication, toRelaunch, running))
      : reviewerNext(ref, waits, published.publication, mine.some((x) => x.role === "reviewer" && onLastPublication(r, x)), attention, toAnswer, reviewers.find((x) => x.pid === p.pid), voidedApproval(r, p.pid), proofs);
  const next = unchanged ? { ...found, text: `${NOTHING_NEW} ${found.text}` } : found;
  const data: ContextData = {
    review: { id: r.id, uid: r.uid, title: r.title, description: r.description, head: r.head, base: r.base, state: r.state, url: reviewUrl(reviews, r.id) },
    you: {
      role: p.role,
      name: p.name,
      pid: p.pid,
      key: ref.key,
      notify: notifyLabel(ref.local.notify),
      stopped: p.stopped ? STOP_LABEL[p.stopped.reason] : null,
      mission: p.role === "reviewer" ? (p.mission ?? null) : null,
    },
    unchanged,
    reviewers: p.role === "owner" ? reviewers : reviewers.map(({ rounds: _r, ...x }) => x),
    summary: p.role === "owner" ? s : withoutRoundLimit(s),
    manifest: manifest ? { version: manifest.n, revision: manifest.revision, data: manifest.data } : null,
    published,
    missingCommits: reviews.missingCommits(r),
    attention,
    toAnswer,
    proofs,
    diagrams,
    projectChecks,
    threads,
    rounds: roundItems,
    next,
  };
  return { markdown: renderContext(data), data };
}

const stateOf = (v: ContextReviewer) => `${v.state === "active" ? "active" : STOP_LABEL[v.state]}${v.counted ? "" : ", no longer counted"}`;
const verdictOf = (v: ContextReviewer) => (v.verdict ? VERDICT_LABEL[v.verdict].toLowerCase() : "no verdict on the latest publication");
const roundsOf = (v: ContextReviewer, max?: number) => `${v.rounds ?? 0}/${max} rounds`;

function verdictLabel(v: ContextReviewer) {
  return `${v.name} (${stateOf(v)}, ${verdictOf(v)}${v.mission ? `; mission: ${oneLine(v.mission)}` : ""})`;
}

function reviewersSection(d: ContextData, o: string[]) {
  o.push("", `## Reviewers (${d.reviewers.length})`, "");
  if (!d.reviewers.length) {
    o.push("None.");
    return;
  }
  for (const v of d.reviewers) {
    o.push(`- **${v.name}** · ${stateOf(v)} · ${verdictOf(v)} · ${roundsOf(v, d.summary.maxRounds)}`);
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

function attentionSection(d: ContextData, o: string[]) {
  // An old manifest may hold owner's notes, a retired kind (ADR 0023): they ask nothing, so the context leaves them out.
  const points = d.attention.filter((a) => a.kind !== "note");
  if (!points.length) return;
  const reviewer = d.you.role === "reviewer";
  o.push("", `## Attention points (${points.length})`, "");
  o.push(
    reviewer
      ? `Answer each point in your round (\`attention\`): verified, not-verified or out-of-scope, with a short note. ` +
          `A decision is the human's to make: \`verified\` means you checked that the owner's choice holds, and your note gives your view. ` +
          `Your answers carry over to later rounds; a new or changed point needs a new answer. ` +
          (d.toAnswer.length ? `Still to answer: ${d.toAnswer.map((i) => `point ${i}`).join(", ")}.` : "You answered every point.")
      : "Each agent reviewer answers every decision and risk (verified, not verified or out of scope) before approving or requesting changes. " +
          "Decisions are the human's to make.",
    "",
  );
  for (const a of points) {
    o.push(`- **Point ${a.index}** (${pointLabel(a)}): ${oneLine(a.text)}`);
    if (a.kind === "decision") {
      if (a.options.length) o.push(`  - Options: ${a.options.map((x) => (x === a.choice ? `**${x}** (the owner's choice)` : x)).join(" · ")}`);
      if (a.choice && !a.options.includes(a.choice)) o.push(`  - The owner's choice: **${a.choice}**`);
      if (!a.choice) o.push("  - No choice from the owner: the human decides.");
    }
    const shown = reviewer ? a.answers.filter((x) => x.pid === d.you.pid) : a.answers;
    for (const x of shown) {
      const older = x.revision < d.published.revision ? ` (given on revision ${x.revision})` : "";
      o.push(`  - ${reviewer ? "Your answer" : x.name}: **${ANSWER_LABEL[x.answer]}**${older}${x.note ? `. ${oneLine(x.note)}` : ""}`);
    }
    if (reviewer && !shown.length) o.push("  - Your answer: **to give in your round**");
    if (!reviewer && a.missing.length) o.push(`  - No answer yet from: ${a.missing.map((x) => x.name).join(", ")}`);
  }
}

function proofsSection(d: ContextData, o: string[]) {
  if (!d.proofs.length && !d.projectChecks) return;
  const reviewer = d.you.role === "reviewer";
  if (d.proofs.length) {
    o.push("", `## Proofs (${d.proofs.length})`, "");
    o.push(
      reviewer
        ? "The owner's evidence that the change works (in the manifest's `proofs`). Reproduce each one you can: run the test on the base and on " +
            "the branch, run the command, look at the screenshots against the UI. List them in your round's `reproduced`: the id when you " +
            'reproduced it, `{"proof": "<id>", "result": "failed", "note": "what you got"}` when you could not. A proof that does not convince ' +
            "you gets a comment on its target, given with each proof below (`@proof:<id>`, or `@media:<id>` for a screenshot no proof refers to)."
        : "Reviewers reproduce your proofs and say so in their round; a thread on a proof marks it challenged until it is resolved.",
      "",
    );
    for (const x of d.proofs) {
      const bits = [
        x.reproducedBy.length ? `reproduced by ${x.reproducedBy.join(", ")}` : "not reproduced",
        ...(x.failedBy.length ? [`failed for ${x.failedBy.join(", ")}`] : []),
        ...(x.challenged.length ? [`challenged (${x.challenged.map((t) => `T${t}`).join(", ")})`] : []),
        ...(reviewer ? [x.yours ? `you: ${x.yours}` : "you: to reproduce"] : []),
      ];
      o.push(`- **${x.id}** (${x.kind}, comment on \`${x.target}\`): ${oneLine(x.title)} · ${bits.join(" · ")}`);
    }
  }
  if (d.projectChecks) o.push("", `Project checks reported by the owner: ${d.projectChecks}`);
}

function diagramsSection(d: ContextData, o: string[]) {
  if (!d.diagrams.length) return;
  const reviewer = d.you.role === "reviewer";
  o.push("", `## Diagrams (${d.diagrams.length})`, "");
  o.push(
    reviewer
      ? "The owner drew these diagrams from what they believe the code does. Check each one against the code: a node that disagrees " +
          "gets a comment on `@node:<diagram>/<node>`, a missing or wrong step, edge or relation a comment on the diagram's target. " +
          "Unproven parts are changes no proof or test covers: say in a thread which of them need evidence, and test the ones you can."
      : "Reviewers check your diagrams against the code. Give an unproven part its evidence (`proofs`, `tests` on the node or edge), " +
          "or leave it unproven when nothing can show it.",
    "",
  );
  for (const x of d.diagrams) {
    const ev = x.unproven === null ? "" : x.unproven.length ? ` · unproven: ${x.unproven.map(oneLine).join("; ")}` : " · every change proven";
    o.push(`- **${x.id}** (${x.kind}, comment on \`${x.target}\`): ${oneLine(x.title)}${ev}`);
  }
}

function renderContext(d: ContextData): string {
  const s = d.summary;
  const o: string[] = [];
  o.push(`# LoopReview · review #${d.review.id}: ${d.review.title}`, "");
  o.push(`- Review: #${d.review.id} · uid ${d.review.uid} · ${d.review.head} → ${d.review.base} · ${d.review.state === "open" ? "open" : "closed"}`);
  o.push(`- Web UI: ${d.review.url} (needs lr serve running; use the port it prints)`);
  o.push(`- You: ${d.you.role} "${d.you.name}"${d.you.stopped ? ` (no longer reviewing: ${d.you.stopped})` : ""} · key \`${d.you.key}\``);
  o.push(`- Contact: ${d.you.notify}`);
  if (d.unchanged !== null) o.push(`- Since your last call with this key: ${d.unchanged ? "nothing new" : "new activity"}`);
  o.push(
    `- Publications: ${s.round}${d.you.role === "owner" ? ` · round limit: ${s.maxRounds} per reviewer` : ""} · latest: publication ${d.published.publication} (${d.published.review} review), ` +
      `revision ${d.published.revision} (${shortSha(d.published.head)})`,
  );
  o.push(`- Ready for PR: ${s.readyForPr ? "yes" : `no (${s.notReady})`}${s.pr ? ` · PR created: ${s.pr.url}` : ""}`);
  const userApproval = s.humanApprover
    ? `given (${s.humanApprover})${s.createPrWhenReady ? " · create the PR once ready" : " · they create the PR themselves, or ask you"}`
    : s.autoApprove
      ? "not needed (auto-approved: the user said they will not review)"
      : "required";
  o.push(`- User's approval: ${userApproval}`);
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

  attentionSection(d, o);
  proofsSection(d, o);
  diagramsSection(d, o);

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
    o.push("", `### ${t.id} · ${where} · ${KIND_LABEL[t.kind]}${t.kind === "fix" || t.status === "fixed" ? " (blocking)" : ""} · ${STATUS_LABEL[t.status]}`);
    if (t.target) o.push(`Target: \`${t.target}\``);
    if (t.outdated) o.push("_Code changed since: the snippet is the one from when the thread was anchored._");
    if (t.snippet.length) {
      const code = t.snippet.map((x) => x.text).join("\n");
      o.push(`${fence(code)}${langOf(t.path)}`, code, fence(code));
    }
    for (const c of t.comments) {
      const action = c.action ? ` [${ACTION_LABEL[c.action as keyof typeof ACTION_LABEL]}${c.fixedIn ? ` in ${shortSha(c.fixedIn)}` : ""}]` : "";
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

function stalledHint(publication: number, running: ContextReviewer[]): string {
  if (!running.length) return "";
  const list = running.map((v) => `"${v.name}": \`${v.relaunch}\``).join("; ");
  return ` If the subagent of an ephemeral reviewer ended without sending its round on publication ${publication}, relaunch it once more, with its mission: ${list}.`;
}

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

const ORPHAN_WHY: Record<OrphanReason, (name: string) => string> = {
  stopped: (n) => `${n} stopped`,
  unreachable: (n) => `${n} is unreachable`,
  relaunched: (n) => `${n} was relaunched`,
  "round-limit": (n) => `${n} used its rounds`,
  human: () => "the user opened it",
};

/**
 * Fixed threads no agent will verify block the PR until the user resolves or reopens them. When the owner has
 * nothing else to do, that request is its next step; otherwise it comes after what the step asks.
 */
function withOrphanFixes(ref: KeyRef, s: ReviewSummary, next: ContextData["next"]): ContextData["next"] {
  const r = ref.review;
  const orphans = r.state === "open" ? orphanFixes(r) : [];
  if (!orphans.length) return next;
  const one = orphans.length === 1;
  const list = orphans.map((x) => `T${x.thread.id} (${ORPHAN_WHY[x.reason](x.author)})`).join(", ");
  const ask =
    `${list} ${one ? "is" : "are"} marked fixed, but no reviewer will verify ${one ? "it" : "them"}, and only whoever opened a thread resolves it: ` +
    `the review is not ready until the user does. Ask the user to verify ${one ? "it" : "them"} in the web UI (lr serve): resolve if the fix is right, reopen otherwise.`;
  // Once the user approved, these fixes may be all that is left: new reviewers could not resolve them. Not while
  // another fix still waits for a reviewer, nor while the branch is behind (the owner catches up first).
  const onlyThese = !!s.humanApprover && !s.branchBehind && orphans.length === s.toVerify && s.notReadyReasons.every((x) => x.code === "to-verify");
  // Waiting for the reviewers is no idle step: it carries the hint to relaunch a stalled ephemeral reviewer.
  const idle = onlyThese || next.text.startsWith("Human decision needed");
  // The request comes first: the step's text usually ends with ":" before its command.
  if (!idle) return { ...next, text: `${ask} Meanwhile: ${next.text}` };
  return {
    text: (s.needsHuman ? `Human decision needed: ${s.needsHuman}. ` : "") + `${ask} Do not start anything else, and end your turn. To check the state afterwards:`,
    command: `lr resume --key ${ref.key}`,
    file: null,
    example: null,
  };
}

function ownerNext(
  ref: KeyRef,
  s: ReviewSummary,
  toAnswer: ContextThread[],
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
  const human = humanVerdict(r);
  // Without the user's verdict, a thread where the user wrote last (a question from their round) comes before the handoff.
  // Agents' questions don't: answering them takes a publication, which would undo the approvals.
  const userAsks = toAnswer.some((t) => {
    const last = r.threads.find((x) => `T${x.id}` === t.id)?.comments.filter((c) => !c.draft).at(-1);
    return last !== undefined && isHuman(last.author);
  });
  // The PR exists and the review is still ready: nothing is left. Commits made after it, or a new publication that
  // asks the reviewers again, fall through to the usual steps below.
  if (s.pr && s.readyForPr && !toAnswer.length && !s.unpublishedCommits && !s.publishedHeadLost && !toRelaunch.length) {
    return {
      text: `The pull request is created: ${s.pr.url}. Nothing is left to do in lr; keep your contact working, the user can still comment. End your turn.`,
      command: null,
      file: null,
      example: null,
    };
  }
  if (s.readyForPr && !s.pr && (human || !userAsks)) {
    const text = !human
      ? "The agents approved and the review is auto-approved (the user said they will not review). Create the PR (the branch must be pushed):"
      : s.createPrWhenReady
        ? "The review is ready for the PR, and the user asked you to create it once ready: push the branch, check the PR " +
          "and its description with --dry-run, then create it:"
        : "The review is ready for the PR. The user approved without asking you to create it: they create it from the web UI, or ask you to. " +
          "Do not create it unless they ask, and end your turn. When they ask (the branch must be pushed):";
    return { text, command: `lr create-pr --key ${k}`, file: null, example: null };
  }
  if (s.awaitingUser && !userAsks) {
    // A comment round with a body and no thread has nothing to reply to in lr: it is answered to the user directly.
    const said = r.rounds.filter((x) => x.role === "reviewer" && isHuman(x.author) && onLastPublication(r, x)).at(-1);
    const answer =
      said?.verdict === "comment" && said.body.trim()
        ? "The user commented in their last round (under Rounds received): answer them first, in your conversation with them, " +
          "or fix, commit and publish if they ask for a change. "
        : "";
    return {
      text:
        answer +
        "The agents approved: the PR now waits for the user's approval. Send the user the Web UI link so they can review in turn, " +
        "then end your turn: their round notifies you. If they tell you instead that they will not review, run:",
      command: `lr auto-approve --key ${k}`,
      file: null,
      example: null,
    };
  }
  if (s.needsHuman) {
    return {
      text: `Human decision needed: ${s.needsHuman}. Do not start anything: the human decides in the web UI (lr serve). To check the state afterwards:`,
      command: `lr resume --key ${k}`,
      file: null,
      example: null,
    };
  }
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
          "Then publish everything in a single call (your commits are published with it). With new commits, send an updated manifest, " +
          'or "manifestUnchanged": true when the current one still describes the code:',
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
        : `${s.unpublishedCommits} unpublished commit(s): the reviewers do not see them. Publish them when they are ready, with an updated manifest ` +
          '(or "manifestUnchanged": true only after checking that the current one still describes the code):',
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

function reviewerNext(
  ref: KeyRef,
  toHandle: ContextThread[],
  publication: number,
  reviewed: boolean,
  attention: AttentionPointView[],
  toAnswer: number[],
  me?: ContextReviewer,
  approved?: number | null,
  proofs: ContextProof[] = [],
): ContextData["next"] {
  const k = ref.key;
  if (ref.participant.stopped) return { text: "You are no longer reviewing this review: your key now only accepts lr resume.", command: null, file: null, example: null };
  if (ref.review.state !== "open") return { text: "The review is closed: nothing to review.", command: null, file: null, example: null };
  if (!reviewed && me && atRoundLimit({ rounds: me.rounds ?? 0 }, ref.review.maxRounds)) {
    return {
      text:
        `No review is asked of you on publication ${publication} for now: send nothing and end your turn. ` +
        (ref.local.notify.kind === "owner" ? "The owner relaunches you if the human asks you to go on." : "You will be notified if the human asks you to go on."),
      command: null,
      file: null,
      example: null,
    };
  }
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
  const fixed = toHandle.filter((t) => t.status === "fixed");
  const replies = toHandle.map((t) =>
    t === fixed[0]
      ? { thread: t.id, action: "resolve" }
      : t === fixed[1]
        ? { thread: t.id, action: "reopen", body: "Still there: …" }
        : { thread: t.id, body: "Your answer to the owner." },
  );
  return {
    text:
      (approved ? `You approved publication ${approved}; publication ${publication} changed the code: check it again (what changed since your last round is above). ` : "") +
      `Review publication ${publication} (git commands above), then send your whole round in a single call. ` +
      "`publication` is the one in this context: your lines and targets refer to it. `verdict`: approve, changes or comment " +
      "(approve only on the latest publication). `kind`: fix (blocking), suggest, question. " +
      "A finding with no known code line (UI test, performance measure) goes on `\"target\": \"@review\"`, the whole review. " +
      "List what you checked in `checks`, one short line each with how (read, ran, browser or measured) and the result: " +
      "it is what a human sees first of your round. " +
      (proofs.length
        ? `Reproduce the owner's proofs (${proofs.map((x) => x.id).join(", ")}) and list them in \`reproduced\`: an id when it holds, ` +
          '`{"proof": "<id>", "result": "failed", "note": "…"}` when it does not. '
        : "") +
      "You only resolve (resolve) or reopen (reopen) your own threads; a plain reply works on any thread." +
      (toAnswer.length
        ? ` Before approve or changes, answer each attention point still to answer (${toAnswer.map((i) => `point ${i}`).join(", ")}) in \`attention\`: ` +
          "`verified` (you checked it: say how), `not-verified` (you could not: say why) or `out-of-scope` (not your mission), with a short `note`."
        : attention.some((a) => a.kind !== "note")
          ? " You answered every attention point: send `attention` again only to change an answer."
          : ""),
    command: `lr publish --key ${k} --file round.json`,
    file: "round.json",
    example: {
      publication,
      verdict: "changes",
      body: "Summary of your round.",
      checks: [
        { how: "ran", what: "typecheck and the test suite", result: "all pass" },
        { how: "browser", what: "the export dialog at 390px", result: "the CSV downloads" },
        { how: "read", what: "the whole diff" },
      ],
      ...(proofs.length
        ? { reproduced: proofs.map((x, n) => (n === 1 ? { proof: x.id, result: "failed", note: "What you ran and what you got." } : x.id)) }
        : {}),
      comments: [
        { path: "src/file.ts", line: 12, endLine: 14, kind: "fix", body: "What is wrong and why." },
        { target: "@summary", kind: "question", body: "Question about the manifest." },
        { target: "@review", kind: "fix", body: "A bug found while testing, with no known code line: how to reproduce it." },
      ],
      ...(replies.length ? { replies } : {}),
      ...(toAnswer.length
        ? {
            attention: toAnswer.map((i, n) =>
              n === 0
                ? { point: i, answer: "verified", note: "What you checked and how." }
                : n === 1
                  ? { point: i, answer: "not-verified", note: "Why you could not check it." }
                  : { point: i, answer: "out-of-scope", note: "Why it is outside your mission." },
            ),
          }
        : {}),
    },
  };
}
