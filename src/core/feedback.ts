import { nameIn } from "./approval.ts";
import { ANSWER_LABEL, pointKey } from "./attention.ts";
import { checkLine } from "./checks.ts";
import { reproducedLine } from "./proofs.ts";
import { pointLabel, TARGET_SECTIONS, targetLabel, targetSection } from "./manifest.ts";
import { withImagePaths } from "./mediaref.ts";
import type { Actor, AttentionReply, Comment, CommentAction, Kind, Manifest, Participant, ProofReproduction, Review, Round, RoundCheck, RoundScope, Thread, ThreadPosition, ThreadTarget, Verdict } from "./model.ts";

export type Placer = (t: Thread) => Pick<ThreadPosition, "path" | "start" | "end" | "side" | "outdated">;
const anchor: Placer = (t) => ({ path: t.path, start: t.start, end: t.end, side: t.side, outdated: false });

export const KIND_LABEL: Record<Kind, string> = {
  fix: "To fix",
  suggest: "Suggestion",
  question: "Question",
  nit: "Nit",
  praise: "Praise",
};
export const VERDICT_LABEL: Record<Verdict, string> = {
  comment: "Comments",
  approve: "Approved",
  changes: "Changes requested",
};
export const ACTION_LABEL: Record<CommentAction, string> = {
  fixed: "Marked fixed",
  dispute: "Disputed",
  resolve: "Resolved",
  reopen: "Reopened",
};

const LANG: Record<string, string> = {
  ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", mjs: "js", cjs: "js", json: "json", py: "python", rb: "ruby",
  go: "go", rs: "rust", java: "java", kt: "kotlin", cs: "csharp", php: "php", c: "c", h: "c", cpp: "cpp",
  hpp: "cpp", swift: "swift", css: "css", scss: "scss", html: "html", vue: "vue", svelte: "svelte",
  sh: "bash", ps1: "powershell", yml: "yaml", yaml: "yaml", toml: "toml", sql: "sql", md: "markdown",
};
export const langOf = (path: string) => LANG[path.split(".").pop()?.toLowerCase() ?? ""] ?? "";

export const lineLabel = (t: Pick<Thread, "start" | "end" | "side">) =>
  (t.start === t.end ? `L${t.start}` : `L${t.start}-${t.end}`) + (t.side === "old" ? " (old version)" : "");

const fence = (s: string) => (s.includes("```") ? "~~~~" : "```");

export interface FeedbackInput {
  review: Pick<Review, "id" | "title" | "base" | "head"> & { participants?: Participant[] };
  author: Actor;
  role: Round["role"];
  verdict: Verdict;
  body: string;
  revision: number;
  threads: Thread[];
  replies: { thread: Thread; comment: Comment }[];
  place?: Placer;
  scope?: RoundScope;
  manifest?: Manifest | null;
  mediaPath?: (mediaId: string) => string;
  attention?: AttentionReply[];
  checks?: RoundCheck[];
  reproduced?: ProofReproduction[];
}

const TARGET_RANK: Record<ThreadTarget["type"], number> = { review: 0, summary: 1, attention: 2, media: 3, proof: 3, component: 4, node: 5 };
const targetOrder = (t: ThreadTarget) => TARGET_RANK[t.type] * 10_000 + (t.type === "attention" ? t.index : 0);

export function renderFeedback(i: FeedbackInput): string {
  const out: string[] = [];
  const id = i.review.id;
  const arch = i.scope === "architecture";
  out.push(`# ${arch ? "Architecture review" : "Local review"} #${id}: ${i.review.title}`);
  const authorWhat = i.author.pid
    ? `owner publication${arch ? " (architecture review)" : ""}`
    : arch ? "architecture review request" : "owner's reply";
  const what = i.role === "author" ? authorWhat : VERDICT_LABEL[i.verdict];
  const name = (a: Actor) => nameIn(i.review.participants, a);
  const text = (s: string) => (i.mediaPath ? withImagePaths(s, i.mediaPath) : s);
  out.push(`${i.review.head} → ${i.review.base} · revision ${i.revision} · ${name(i.author)}${i.author.agent ? " (agent)" : ""} · ${what}`);
  if (i.checks?.length) out.push("", "Checked:", "", ...i.checks.map(checkLine));
  if (i.reproduced?.length) out.push("", "Proofs:", "", ...i.reproduced.map(reproducedLine));
  if (i.body.trim()) out.push("", text(i.body.trim()));

  type Item = { group: string; targeted: boolean; line: number; text: string };
  const items: Item[] = [];
  const place = i.place ?? anchor;
  const where = (t: Thread, pos: ReturnType<Placer>) => (t.target ? targetLabel(t.target, i.manifest) : lineLabel(pos));
  const slot = (t: Thread, pos: ReturnType<Placer>) =>
    t.target
      ? { group: targetSection(t.target), targeted: true, line: targetOrder(t.target) }
      : { group: pos.path, targeted: false, line: pos.start };
  for (const t of i.threads) {
    const pos = place(t);
    const first = t.comments[0];
    const lang = langOf(t.path);
    const parts = [`### T${t.id} · ${where(t, pos)} · ${KIND_LABEL[t.kind]}${t.kind === "fix" ? " (blocking)" : ""}`];
    if (pos.outdated) parts.push(`_Excerpt from revision ${t.revision}: this code has changed since._`);
    if (t.snippet.length) {
      const code = t.snippet.map((s) => s.text).join("\n");
      parts.push(`${fence(code)}${lang}`, code, fence(code));
    }
    if (t.quote) parts.push(`> "${t.quote}"`, "");
    if (first?.body) parts.push(text(first.body));
    if (first?.suggestion !== undefined) {
      parts.push("", `Suggested change (replaces ${lineLabel(pos)}):`, `${fence(first.suggestion)}${lang}`, first.suggestion, fence(first.suggestion));
    }
    items.push({ ...slot(t, pos), text: parts.join("\n") });
  }
  for (const { thread: t, comment: c } of i.replies) {
    const pos = place(t);
    const title = c.action ? ACTION_LABEL[c.action] : "Reply";
    const parts = [`### T${t.id} · ${where(t, pos)} · ${title} (thread by ${name(t.author)})`];
    const root = text(t.comments[0]?.body ?? "").split("\n")[0];
    if (root) parts.push(`> ${root}`, "");
    if (c.body) parts.push(text(c.body));
    if (c.fixedIn) parts.push(`Fixed in ${c.fixedIn.slice(0, 10)}.`);
    if (c.suggestion !== undefined) parts.push("", `${fence(c.suggestion)}${langOf(t.path)}`, c.suggestion, fence(c.suggestion));
    items.push({ ...slot(t, pos), text: parts.join("\n") });
  }
  const sections = TARGET_SECTIONS.filter((s) => items.some((x) => x.targeted && x.group === s));
  const files = [...new Set(items.filter((x) => !x.targeted).map((x) => x.group))].sort();
  for (const [group, targeted] of [...sections.map((s) => [s, true] as const), ...files.map((p) => [p, false] as const)]) {
    out.push("", `## ${group}`);
    const list = items.filter((x) => x.group === group && x.targeted === targeted).sort((a, b) => a.line - b.line);
    for (const it of list) out.push("", it.text);
  }
  if (i.attention?.length) {
    out.push("", "## Attention points", "");
    const keys = (i.manifest?.attention ?? []).map(pointKey);
    for (const a of i.attention) {
      const at = keys.indexOf(pointKey(a));
      const text = a.text.replace(/\s+/g, " ").trim();
      out.push(
        `- ${at >= 0 ? `Point ${at}` : "Point no longer in the manifest"} (${pointLabel(a)}: ${text}): **${ANSWER_LABEL[a.answer]}**` +
          (a.note ? `. ${a.note.replace(/\n/g, "\n  ")}` : ""),
      );
    }
  }
  if (!items.length && !i.body.trim() && !i.attention?.length && !i.checks?.length && !i.reproduced?.length) out.push("", "_No comments._");

  out.push("", "---");
  if (i.role === "reviewer") {
    out.push(
      `To reply (owner): ${arch ? "fix the manifest" : "fix and commit"}, then a single ` +
        `\`lr publish --key <your key> --file reply.json\` with \`replies\` (\`fixed\` and its \`commit\`, \`dispute\` and why, ` +
        `or a plain reply)${arch ? " and the fixed `manifest`" : ""}.`,
    );
  } else {
    out.push(
      `To review (reviewer): ${arch ? "read the manifest" : "read the code of the published revision with git"}, then a single ` +
        `\`lr publish --key <your key> --file round.json\` with \`publication\`, \`verdict\` (approve, changes or comment), ` +
        `your \`comments\`, your \`replies\` (\`resolve\` or \`reopen\`) and an \`attention\` answer to each new or changed attention point.`,
    );
  }
  return out.join("\n") + "\n";
}

export function feedbackForRound(review: Review, round: Round, place?: Placer, mediaPath?: (mediaId: string) => string): string {
  const threads = review.threads.filter((t) => round.threadIds.includes(t.id));
  const replies = round.commentRefs
    .map(([tid, cid]) => {
      const thread = review.threads.find((t) => t.id === tid);
      const comment = thread?.comments.find((c) => c.id === cid);
      return thread && comment ? { thread, comment } : null;
    })
    .filter((x): x is { thread: Thread; comment: Comment } => !!x);
  return renderFeedback({
    review,
    author: round.author,
    role: round.role,
    verdict: round.verdict,
    body: round.body,
    revision: round.revision,
    threads,
    replies,
    place,
    scope: round.scope,
    manifest: review.manifests?.at(-1)?.data ?? null,
    mediaPath,
    ...(round.attention?.length ? { attention: round.attention } : {}),
    ...(round.checks?.length ? { checks: round.checks } : {}),
    ...(round.reproduced?.length ? { reproduced: round.reproduced } : {}),
  });
}
