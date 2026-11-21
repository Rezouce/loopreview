import { nameIn } from "./approval.ts";
import { targetLabel, targetSection } from "./manifest.ts";
import type { Actor, Comment, CommentAction, Kind, Manifest, Participant, Review, Round, RoundScope, Thread, ThreadPosition, ThreadTarget, Verdict } from "./model.ts";

/** Où se trouve un fil dans la révision du message (après commits et renommages). */
export type Placer = (t: Thread) => Pick<ThreadPosition, "path" | "start" | "end" | "side" | "outdated">;
const anchor: Placer = (t) => ({ path: t.path, start: t.start, end: t.end, side: t.side, outdated: false });

export const KIND_LABEL: Record<Kind, string> = {
  fix: "À corriger",
  suggest: "Suggestion",
  question: "Question",
  nit: "Détail",
  praise: "Bien vu",
};
export const VERDICT_LABEL: Record<Verdict, string> = {
  comment: "Commentaires",
  approve: "Approuvé",
  changes: "Changements demandés",
};
export const ACTION_LABEL: Record<CommentAction, string> = {
  fixed: "Marqué corrigé",
  dispute: "Contesté",
  resolve: "Résolu",
  reopen: "Rouvert",
};

const LANG: Record<string, string> = {
  ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", mjs: "js", cjs: "js", json: "json", py: "python", rb: "ruby",
  go: "go", rs: "rust", java: "java", kt: "kotlin", cs: "csharp", php: "php", c: "c", h: "c", cpp: "cpp",
  hpp: "cpp", swift: "swift", css: "css", scss: "scss", html: "html", vue: "vue", svelte: "svelte",
  sh: "bash", ps1: "powershell", yml: "yaml", yaml: "yaml", toml: "toml", sql: "sql", md: "markdown",
};
export const langOf = (path: string) => LANG[path.split(".").pop()?.toLowerCase() ?? ""] ?? "";

export const lineLabel = (t: Pick<Thread, "start" | "end" | "side">) =>
  (t.start === t.end ? `L${t.start}` : `L${t.start}-${t.end}`) + (t.side === "old" ? " (ancienne version)" : "");

const fence = (s: string) => (s.includes("```") ? "~~~~" : "```");

export interface FeedbackInput {
  /** `participants` : les noms affichés des agents viennent de leur participant (par pid). */
  review: Pick<Review, "id" | "title" | "base" | "head"> & { participants?: Participant[] };
  author: Actor;
  role: Round["role"];
  verdict: Verdict;
  body: string;
  revision: number;
  threads: Thread[];
  replies: { thread: Thread; comment: Comment }[];
  /** Par défaut, l'ancrage d'origine du fil. */
  place?: Placer;
  scope?: RoundScope;
  /** Manifeste courant : donne le titre des cibles des fils hors lignes. */
  manifest?: Manifest | null;
}

/** Ordre des fils ciblés : celui du manifeste (résumé, points d'attention, médias, composants, schémas). */
const TARGET_RANK: Record<ThreadTarget["type"], number> = { summary: 0, attention: 1, media: 2, component: 3, node: 4 };
const targetOrder = (t: ThreadTarget) => TARGET_RANK[t.type] * 10_000 + (t.type === "attention" ? t.index : 0);

/** Le message Markdown qu'un agent reçoit pour une revue envoyée (ou à envoyer). */
export function renderFeedback(i: FeedbackInput): string {
  const out: string[] = [];
  const id = i.review.id;
  const arch = i.scope === "architecture";
  out.push(`# ${arch ? "Revue d'architecture" : "Revue locale"} #${id} : ${i.review.title}`);
  // Un round de l'owner (agent avec pid) est une publication ; un auteur sans pid (revue créée depuis l'interface) répond.
  const authorWhat = i.author.pid
    ? `publication de l'owner${arch ? " (revue d'architecture)" : ""}`
    : arch ? "demande de revue d'architecture" : "réponse de l'auteur";
  const what = i.role === "author" ? authorWhat : VERDICT_LABEL[i.verdict];
  const name = (a: Actor) => nameIn(i.review.participants, a);
  out.push(`${i.review.head} → ${i.review.base} · révision ${i.revision} · ${name(i.author)}${i.author.agent ? " (agent)" : ""} · ${what}`);
  if (i.body.trim()) out.push("", i.body.trim());

  // Un fil ciblé est rangé sous sa section (`group`), dans l'ordre du manifeste ; un fil de code sous son fichier.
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
    const parts = [`### T${t.id} · ${where(t, pos)} · ${KIND_LABEL[t.kind]}${t.kind === "fix" ? " (bloquant)" : ""}`];
    if (pos.outdated) parts.push(`_Extrait de la révision ${t.revision} : ce code a changé depuis._`);
    if (t.snippet.length) {
      const code = t.snippet.map((s) => s.text).join("\n");
      parts.push(`${fence(code)}${lang}`, code, fence(code));
    }
    if (t.quote) parts.push(`> « ${t.quote} »`, "");
    if (first?.body) parts.push(first.body);
    if (first?.suggestion !== undefined) {
      parts.push("", `Modification proposée (remplace ${lineLabel(pos)}) :`, `${fence(first.suggestion)}${lang}`, first.suggestion, fence(first.suggestion));
    }
    items.push({ ...slot(t, pos), text: parts.join("\n") });
  }
  for (const { thread: t, comment: c } of i.replies) {
    const pos = place(t);
    const title = c.action ? ACTION_LABEL[c.action] : "Réponse";
    const parts = [`### T${t.id} · ${where(t, pos)} · ${title} (fil de ${name(t.author)})`];
    const root = t.comments[0]?.body.split("\n")[0];
    if (root) parts.push(`> ${root}`, "");
    if (c.body) parts.push(c.body);
    if (c.fixedIn) parts.push(`Corrigé dans ${c.fixedIn.slice(0, 10)}.`);
    if (c.suggestion !== undefined) parts.push("", `${fence(c.suggestion)}${langOf(t.path)}`, c.suggestion, fence(c.suggestion));
    items.push({ ...slot(t, pos), text: parts.join("\n") });
  }
  // Vue d'ensemble, puis Architecture, puis les fichiers.
  const sections = ["Vue d'ensemble", "Architecture"].filter((s) => items.some((x) => x.targeted && x.group === s));
  const files = [...new Set(items.filter((x) => !x.targeted).map((x) => x.group))].sort();
  for (const [group, targeted] of [...sections.map((s) => [s, true] as const), ...files.map((p) => [p, false] as const)]) {
    out.push("", `## ${group}`);
    const list = items.filter((x) => x.group === group && x.targeted === targeted).sort((a, b) => a.line - b.line);
    for (const it of list) out.push("", it.text);
  }
  if (!items.length && !i.body.trim()) out.push("", "_Aucun commentaire._");

  out.push("", "---");
  if (i.role === "reviewer") {
    out.push(
      `Pour répondre (owner) : ${arch ? "corrigez le manifeste" : "corrigez et committez"}, puis un seul ` +
        `\`lr publish --key <votre clé> --file reponse.json\` avec \`replies\` (\`fixed\` et son \`commit\`, \`dispute\` et pourquoi, ` +
        `ou une simple réponse)${arch ? " et le `manifest` corrigé" : ""}.`,
    );
  } else {
    out.push(
      `Pour relire (reviewer) : ${arch ? "lisez le manifeste" : "lisez le code de la révision publiée avec git"}, puis un seul ` +
        `\`lr publish --key <votre clé> --file revue.json\` avec \`revision\`, \`verdict\` (approve, changes ou comment), ` +
        `vos \`comments\` et vos \`replies\` (\`resolve\` ou \`reopen\`).`,
    );
  }
  return out.join("\n") + "\n";
}

/** Rejoue un round publié à partir de l'état de la revue. */
export function feedbackForRound(review: Review, round: Round, place?: Placer): string {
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
  });
}
