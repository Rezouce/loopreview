import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { ACTION_LABEL, KIND_LABEL, VERDICT_LABEL } from "../core/feedback.ts";
import * as g from "../core/git.ts";
import { ATTENTION_LABEL, parseTarget, targetLabel } from "../core/manifest.ts";
import type { Actor, ArchitectureState, Kind, Manifest, Review, Round, RoundScope, ThreadStatus, Verdict } from "../core/model.ts";
import { THREAD_STATUSES } from "../core/model.ts";
import { configDir, Projects } from "../core/projects.ts";
import { ReviewError, Reviews, summarize } from "../core/reviews.ts";
import { Share, type PushReport } from "../core/share.ts";
import { GUIDE, USAGE } from "./guide.ts";

export interface Io {
  cwd: string;
  env: Record<string, string | undefined>;
  out: (s: string) => void;
  err: (s: string) => void;
  stdin?: () => string;
  /** Lance le serveur web (injecté pour ne pas charger le serveur dans les tests de la CLI). */
  serve?: (opts: { projects: Projects; me: Actor | undefined; port: number; open: boolean; project: string | null }) => Promise<void>;
}

export class UsageError extends Error {}

const COMMON = {
  as: { type: "string" },
  human: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

type Opts = NonNullable<ParseArgsConfig["options"]>;

function parse<O extends Opts>(args: string[], options: O) {
  try {
    return parseArgs({ args, options: { ...COMMON, ...options }, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (sha: string) => sha.slice(0, 8);
const STATUS_LABEL: Record<ThreadStatus, string> = { open: "ouvert", fixed: "corrigé ?", disputed: "contesté", resolved: "résolu" };
const STATUS_COUNT: Record<ThreadStatus, [string, string]> = {
  open: ["ouvert", "ouverts"],
  fixed: ["corrigé à vérifier", "corrigés à vérifier"],
  disputed: ["contesté", "contestés"],
  resolved: ["résolu", "résolus"],
};

export async function main(argv: string[], io: Io): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
      io.out(USAGE);
      return 0;
    }
    if (cmd === "guide") {
      io.out(GUIDE);
      return 0;
    }
    if (cmd === "version" || cmd === "--version") {
      io.out("0.1.0\n");
      return 0;
    }
    const handler = COMMANDS[cmd];
    if (!handler) throw new UsageError(`Commande inconnue : ${cmd}. Voir « lr help ».`);
    if (rest.includes("--help") || rest.includes("-h")) {
      io.out(USAGE);
      return 0;
    }
    let reviews: Reviews | undefined;
    const ctx: Ctx = {
      io,
      // Construit à la demande : « lr serve » doit marcher hors d’un dépôt.
      get reviews() {
        return (reviews ??= new Reviews(io.cwd));
      },
      projects: new Projects(configDir(io.env)),
    };
    const code = await handler(rest, ctx);
    // Les handlers renvoient parfois la valeur de io.out (un booléen) : seul un nombre est un code de sortie.
    return typeof code === "number" ? code : 0;
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`lr : ${e.message}\n`);
      return 2;
    }
    if (e instanceof ReviewError || e instanceof g.GitError || e instanceof Error) {
      io.err(`lr : ${e.message}\n`);
      return 1;
    }
    throw e;
  }
}

interface Ctx {
  io: Io;
  readonly reviews: Reviews;
  projects: Projects;
}

/** Ajoute le dépôt courant à la liste des projets de l’interface (silencieux hors d’un dépôt). */
function registerCwd(ctx: Ctx): string | null {
  try {
    return ctx.projects.add(ctx.io.cwd).project.id;
  } catch {
    return null;
  }
}
type Handler = (args: string[], ctx: Ctx) => Promise<number | void> | number | void;

/* ---------- helpers ---------- */

function actorOf(values: { as?: string; human?: boolean }, ctx: Ctx): Actor {
  const name = (values.as ?? ctx.io.env.LR_AS)?.trim();
  if (name) return { name, agent: !(values.human || ctx.io.env.LR_HUMAN === "1") };
  return { name: g.userName(ctx.reviews.root), agent: false };
}

/** Numéro de revue, uid ou préfixe d'uid (4 caractères au moins) ; sans argument, la revue de la branche courante. */
function reviewIdOf(arg: string | undefined, ctx: Ctx): number {
  if (arg !== undefined) {
    if (!/^#?\d+$/.test(arg) && !/^[a-z2-7]{4,10}$/i.test(arg)) throw new UsageError(`Revue invalide : ${arg} (attendu : un numéro ou un uid).`);
    return ctx.reviews.resolveId(arg);
  }
  const r = ctx.reviews.findForBranch(g.currentBranch(ctx.reviews.root));
  if (!r) throw new UsageError("Aucune revue ouverte sur la branche courante : précisez son numéro.");
  return r.id;
}

function threadIdOf(arg: string | undefined): number {
  const m = arg ? /^[Tt]?(\d+)$/.exec(arg) : null;
  if (!m) throw new UsageError(`Fil invalide : ${arg ?? "(manquant)"} (attendu : T<n>).`);
  return Number(m[1]);
}

/** Durée en secondes, strictement positive (« 2s » ou « 10m » sont refusés plutôt que mal compris). */
function seconds(v: string | undefined, def: number, name: string): number {
  const n = v === undefined ? def : Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new UsageError(`${name} attend un nombre de secondes positif (reçu : ${v}).`);
  return n;
}

function positiveInt(v: string, name: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`${name} attend un entier positif (reçu : ${v}).`);
  return n;
}

/** [id] T<n> : l'identifiant de revue est facultatif. */
function idAndThread(pos: string[], ctx: Ctx): [number, number] {
  if (pos.length === 1) return [reviewIdOf(undefined, ctx), threadIdOf(pos[0])];
  if (pos.length === 2) return [reviewIdOf(pos[0], ctx), threadIdOf(pos[1])];
  throw new UsageError("Attendu : [id] T<n>.");
}

function textOf(ctx: Ctx, inline: string | undefined, file: string | undefined): string | undefined {
  if (file !== undefined) return readFileSync(file === "-" ? 0 : file, "utf8").replace(/\r\n/g, "\n");
  if (inline === "-") return (ctx.io.stdin?.() ?? readFileSync(0, "utf8")).replace(/\r\n/g, "\n");
  return inline;
}

function json(ctx: Ctx, data: unknown) {
  ctx.io.out(JSON.stringify(data, null, 2) + "\n");
}

const ARCH_LABEL: Record<ArchitectureState["state"], string> = {
  none: "aucune demande",
  requested: "demandée, en attente des relecteurs",
  approved: "approuvée",
  changes: "changements demandés",
};
const archLine = (a: ArchitectureState) => ARCH_LABEL[a.state] + (a.by.length ? ` par ${a.by.join(", ")}` : "");
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = one + "s") => `${n} ${n > 1 ? many : one}`;

/** Ce que contient un manifeste, en une ligne. */
function manifestContents(m: Manifest): string {
  const parts = [
    m.summary?.trim() ? "résumé" : "",
    m.attention?.length ? plural(m.attention.length, "point d'attention", "points d'attention") : "",
    m.media?.length ? plural(m.media.length, "média") : "",
    m.components?.length ? plural(m.components.length, "composant") : "",
    m.diagrams?.length ? plural(m.diagrams.length, "schéma") : "",
    m.symbols?.length ? plural(m.symbols.length, "symbole") : "",
  ].filter(Boolean);
  return parts.join(", ") || "vide";
}

/** Le manifeste à reprendre dans le corps de la PR GitHub : résumé et points d'attention. */
function prManifest(m: Manifest | undefined): string {
  if (!m) return "";
  const parts: string[] = [];
  if (m.summary?.trim()) parts.push(m.summary.trim());
  if (m.attention?.length) {
    const items = m.attention.map(
      (a) => `- **${cap(ATTENTION_LABEL[a.level])}** : ${a.text.trim()}${a.refs?.length ? ` (${a.refs.map((x) => `\`${x}\``).join(", ")})` : ""}`,
    );
    parts.push(`### Points d'attention\n\n${items.join("\n")}`);
  }
  return parts.map((p) => p + "\n\n").join("");
}

function roundLine(r: Round) {
  const arch = r.scope === "architecture";
  const what =
    r.role === "author"
      ? arch ? "demande de revue d'architecture" : "réponse de l'auteur"
      : (arch ? "architecture : " : "") + VERDICT_LABEL[r.verdict].toLowerCase();
  const n = r.threadIds.length;
  const m = r.commentRefs.length;
  return `${r.author.name} : ${what} (révision ${r.revision}, ${n} fil${n > 1 ? "s" : ""}, ${m} réponse${m > 1 ? "s" : ""})`;
}

/* ---------- commandes ---------- */

const COMMANDS: Record<string, Handler> = {
  async serve(args, ctx) {
    const { values } = parse(args, { port: { type: "string" }, "no-open": { type: "boolean" } });
    if (!ctx.io.serve) throw new Error("Serveur indisponible.");
    const port = values.port ? Number(values.port) : 4747;
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError(`Port invalide : ${values.port}`);
    const as = (values.as ?? ctx.io.env.LR_AS)?.trim();
    // Dans l'interface, c'est toujours un humain qui agit.
    const me = as ? { name: as, agent: false } : undefined;
    await ctx.io.serve({ projects: ctx.projects, me, port, open: !values["no-open"], project: registerCwd(ctx) });
  },

  open(args, ctx) {
    const { values } = parse(args, {
      base: { type: "string" },
      head: { type: "string" },
      title: { type: "string" },
      description: { type: "string" },
      "description-file": { type: "string" },
      "max-rounds": { type: "string" },
    });
    const { review, existing } = ctx.reviews.open({
      base: values.base,
      head: values.head,
      title: values.title,
      description: textOf(ctx, values.description, values["description-file"]),
      author: actorOf(values, ctx),
      maxRounds: values["max-rounds"] ? Number(values["max-rounds"]) : undefined,
    });
    registerCwd(ctx);
    if (values.json) return json(ctx, { id: review.id, existing, summary: summarize(review) });
    ctx.io.out(
      existing
        ? `Revue #${review.id} déjà ouverte : ${review.head} → ${review.base}.\n`
        : `Revue #${review.id} ouverte : ${review.head} → ${review.base} (« ${review.title} »).\n`,
    );
  },

  list(args, ctx) {
    const { values } = parse(args, { all: { type: "boolean" } });
    const list = ctx.reviews.summaries().filter((s) => values.all || s.state === "open");
    if (values.json) return json(ctx, list);
    if (!list.length) return ctx.io.out("Aucune revue. Créez-en une avec « lr open ».\n");
    for (const s of list) {
      const flags = [
        s.readyForPr ? "prête pour la PR" : "",
        s.needsHuman ? `arbitrage : ${s.needsHuman}` : "",
        s.branchMissing ? `branche ${s.head} introuvable (lr link ${s.id} <branche>)` : "",
        s.state === "closed" ? "fermée" : "",
      ].filter(Boolean);
      ctx.io.out(
        `#${s.id}  ${s.title}  (${s.uid})\n     ${s.head} → ${s.base} · ${s.author.name} · round ${s.round}/${s.maxRounds} · ` +
          `${s.counts.open + s.counts.fixed + s.counts.disputed} fil(s) à traiter${flags.length ? " · " + flags.join(" · ") : ""}\n`,
      );
    }
  },

  show(args, ctx) {
    const { values, positionals } = parse(args, {});
    const r = ctx.reviews.get(reviewIdOf(positionals[0], ctx));
    const me = actorOf(values, ctx);
    const s = ctx.reviews.summary(r);
    const inbox = ctx.reviews.inbox(r, me);
    const d = ctx.reviews.drafts(r, me);
    const mv = ctx.reviews.manifestView(r, r.revisions.at(-1)!);
    if (values.json) {
      return json(ctx, {
        summary: s,
        uid: r.uid,
        description: r.description,
        revisions: r.revisions,
        rounds: r.rounds.map(({ commentRefs, ...x }) => ({ ...x, replies: commentRefs.length })),
        manifest: mv
          ? {
              version: mv.current.n,
              revision: mv.current.revision,
              at: mv.current.at,
              author: mv.current.author.name,
              behind: mv.behind,
              changedComponents: mv.changedComponents,
            }
          : null,
        you: { name: me.name, role: r.author.name === me.name ? "author" : "reviewer", drafts: d.threads.length + d.replies.length },
        inbox: { rounds: inbox.rounds.map((x) => x.id), revision: inbox.revision?.n ?? null },
      });
    }
    const o: string[] = [];
    o.push(`#${r.id} ${r.title}  [${r.state === "open" ? "ouverte" : "fermée"}] · uid ${r.uid}`);
    o.push(`${r.head} → ${r.base} · auteur ${r.author.name}${r.author.agent ? " (agent)" : ""} · révision ${s.revision} (${short(r.revisions.at(-1)!.head)}) · round ${s.round}/${s.maxRounds}`);
    if (s.branchMissing) o.push(`Branche ${r.head} introuvable ici : lr link ${r.id} <branche>`);
    const missing = ctx.reviews.missingCommits(r);
    if (missing) o.push(missing);
    if (r.description) o.push("", r.description);
    o.push(
      "",
      mv
        ? `Manifeste : version ${mv.current.n}, révision ${mv.current.revision}` +
            (mv.behind ? ` (${plural(mv.behind, "commit")} depuis)` : "") +
            (mv.changedComponents.length ? ` · modifiés depuis : ${mv.changedComponents.join(", ")}` : "") +
            ` · ${manifestContents(mv.current.data)}`
        : `Manifeste : aucun (lr describe ${r.id} --file manifeste.json)`,
    );
    o.push(`Revue d'architecture : ${archLine(s.architecture)}`);
    o.push(`Fils : ${THREAD_STATUSES.map((st) => `${s.counts[st]} ${STATUS_COUNT[st][s.counts[st] > 1 ? 1 : 0]}`).join(" · ")} · ${s.blocking} bloquant${s.blocking > 1 ? "s" : ""}`);
    if (s.approvedBy.length) o.push(`Approuvée par : ${s.approvedBy.join(", ")}`);
    if (s.needsHuman) o.push(`Arbitrage humain nécessaire : ${s.needsHuman}`);
    if (s.readyForPr) o.push(`Prête pour la PR : lr pr ${r.id}`);
    const todo = [...inbox.rounds.map(roundLine), ...(inbox.revision ? [`nouvelle révision ${inbox.revision.n} (${short(inbox.revision.head)})`] : [])];
    o.push("", `Pour vous (${me.name}) : ${todo.length ? "" : "rien de nouveau"}`);
    for (const t of todo) o.push(`  - ${t}`);
    if (d.threads.length || d.replies.length) o.push(`  - ${d.threads.length + d.replies.length} brouillon(s) non envoyé(s) : lr submit ${r.id}`);
    o.push("", "Historique :");
    const events = [
      ...r.revisions.map((v) => ({ at: v.at, text: `révision ${v.n} · ${short(v.head)}` })),
      ...r.rounds.map((x) => ({ at: x.at, text: roundLine(x) })),
    ].sort((a, b) => a.at.localeCompare(b.at));
    for (const e of events) o.push(`  ${e.at.slice(0, 16).replace("T", " ")}  ${e.text}`);
    ctx.io.out(o.join("\n") + "\n");
  },

  diff(args, ctx) {
    const { values, positionals } = parse(args, { "since-review": { type: "boolean" }, stat: { type: "boolean" } });
    const r = ctx.reviews.get(reviewIdOf(positionals[0], ctx));
    const rev = r.revisions.at(-1)!;
    let from = rev.base;
    if (values["since-review"]) {
      const me = actorOf(values, ctx);
      const mine = r.rounds.filter((x) => x.author.name === me.name);
      const last = mine[mine.length - 1];
      if (!last) throw new UsageError(`${me.name} n'a encore envoyé aucune revue : utilisez « lr diff » sans --since-review.`);
      from = r.revisions[last.revision - 1]!.head;
      if (from === rev.head) return ctx.io.out("Aucun nouveau commit depuis votre dernière revue.\n");
    }
    const out = values.stat
      ? g.git(ctx.reviews.root, ["diff", "--stat", "--find-renames", from, rev.head])
      : g.diff(ctx.reviews.root, from, rev.head);
    if (values.json) return json(ctx, { from, to: rev.head, revision: rev.n, diff: out });
    ctx.io.out(out || "Aucune différence.\n");
  },

  describe(args, ctx) {
    const { values, positionals } = parse(args, { file: { type: "string" }, show: { type: "boolean" } });
    if (positionals.length > 1) throw new UsageError("Attendu : [id] --file <manifeste.json> ou [id] --show.");
    if (values.show && values.file) throw new UsageError("--file et --show s'excluent.");
    const id = reviewIdOf(positionals[0], ctx);
    if (values.show) {
      const v = ctx.reviews.manifest(id);
      if (!v) throw new ReviewError(`La revue #${id} n'a pas encore de manifeste : lr describe ${id} --file manifeste.json`, 404);
      return json(ctx, values.json ? v : v.data);
    }
    if (!values.file) throw new UsageError("Attendu : --file <manifeste.json> (« - » pour l'entrée standard) ou --show.");
    const fromStdin = values.file === "-";
    const file = fromStdin ? null : resolve(ctx.io.cwd, values.file);
    const text = file ? readFileSync(file, "utf8") : (ctx.io.stdin?.() ?? readFileSync(0, "utf8"));
    let data: unknown;
    try {
      data = JSON.parse(text.replace(/^﻿/, ""));
    } catch (e) {
      throw new ReviewError(`Manifeste invalide : JSON illisible (${(e as Error).message}).`);
    }
    // Les chemins des médias sont relatifs au fichier du manifeste.
    const res = ctx.reviews.describe(id, actorOf(values, ctx), data, file ? dirname(file) : ctx.io.cwd);
    for (const w of res.warnings) ctx.io.err(`lr : attention, ${w.path} : ${w.message}\n`);
    if (values.json) return json(ctx, res);
    const v = res.version;
    ctx.io.out(
      `Manifeste version ${v.n} enregistré pour la revue #${id} (révision ${v.revision}) : ${manifestContents(v.data)}.\n` +
        `Pour demander une revue d'architecture : lr submit ${id} --scope architecture\n`,
    );
  },

  comment(args, ctx) {
    const { values, positionals } = parse(args, {
      body: { type: "string" },
      "body-file": { type: "string" },
      kind: { type: "string" },
      suggestion: { type: "string" },
      "suggestion-file": { type: "string" },
      old: { type: "boolean" },
      quote: { type: "string" },
      revision: { type: "string" },
    });
    if (positionals.length < 1 || positionals.length > 2) throw new UsageError("Attendu : [id] <chemin>:<ligne>[-<fin>] ou [id] @<cible>.");
    const loc = positionals[positionals.length - 1]!;
    if (loc.startsWith("@")) return commentTarget(ctx, values, positionals.length === 2 ? positionals[0] : undefined, loc);
    const m = /^(.+):(\d+)(?:-(\d+))?$/.exec(loc);
    if (!m) throw new UsageError(`Emplacement invalide : ${loc} (attendu : chemin:ligne ou chemin:début-fin).`);
    const id = reviewIdOf(positionals.length === 2 ? positionals[0] : undefined, ctx);
    const t = ctx.reviews.addThread(id, actorOf(values, ctx), {
      path: m[1]!,
      start: Number(m[2]),
      end: m[3] ? Number(m[3]) : undefined,
      side: values.old ? "old" : "new",
      kind: values.kind as Kind | undefined,
      body: textOf(ctx, values.body, values["body-file"]) ?? "",
      suggestion: textOf(ctx, values.suggestion, values["suggestion-file"]),
      quote: values.quote,
      revision: values.revision === undefined ? undefined : positiveInt(values.revision, "--revision"),
    });
    if (values.json) return json(ctx, t);
    ctx.io.out(`Brouillon T${t.id} ajouté (${KIND_LABEL[t.kind]}, ${t.path}:${t.start}${t.end !== t.start ? "-" + t.end : ""}). Envoyez avec « lr submit ${id} ».\n`);
  },

  reply(args, ctx) {
    const { values, positionals } = parse(args, {
      body: { type: "string" },
      "body-file": { type: "string" },
      fixed: { type: "boolean" },
      commit: { type: "string" },
      dispute: { type: "boolean" },
      suggestion: { type: "string" },
      "suggestion-file": { type: "string" },
    });
    if (values.fixed && values.dispute) throw new UsageError("--fixed et --dispute s'excluent.");
    const [id, tid] = idAndThread(positionals, ctx);
    const res = ctx.reviews.reply(id, tid, actorOf(values, ctx), {
      body: textOf(ctx, values.body, values["body-file"]),
      action: values.fixed ? "fixed" : values.dispute ? "dispute" : undefined,
      fixedIn: values.commit,
      suggestion: textOf(ctx, values.suggestion, values["suggestion-file"]),
    });
    return done(ctx, values.json, res, id, tid);
  },

  resolve(args, ctx) {
    const { values, positionals } = parse(args, { body: { type: "string" }, "body-file": { type: "string" } });
    const [id, tid] = idAndThread(positionals, ctx);
    const res = ctx.reviews.reply(id, tid, actorOf(values, ctx), { body: textOf(ctx, values.body, values["body-file"]), action: "resolve" });
    return done(ctx, values.json, res, id, tid);
  },

  reopen(args, ctx) {
    const { values, positionals } = parse(args, { body: { type: "string" }, "body-file": { type: "string" } });
    const [id, tid] = idAndThread(positionals, ctx);
    const res = ctx.reviews.reply(id, tid, actorOf(values, ctx), { body: textOf(ctx, values.body, values["body-file"]), action: "reopen" });
    return done(ctx, values.json, res, id, tid);
  },

  submit(args, ctx) {
    const { values, positionals } = parse(args, {
      verdict: { type: "string" },
      body: { type: "string" },
      "body-file": { type: "string" },
      scope: { type: "string" },
    });
    const id = reviewIdOf(positionals[0], ctx);
    const round = ctx.reviews.submit(id, actorOf(values, ctx), {
      verdict: values.verdict as Verdict | undefined,
      body: textOf(ctx, values.body, values["body-file"]),
      scope: values.scope as RoundScope | undefined,
    });
    const s = summarize(ctx.reviews.get(id));
    const pushed = autopush(ctx, id);
    if (values.json) return json(ctx, { round, summary: s, ...(pushed ? { push: pushed } : {}) });
    ctx.io.out(`Envoyé : ${roundLine(round)}.\n`);
    if (pushed && "remote" in pushed) ctx.io.out(pushed.remote ? `Revue poussée vers ${pushed.remote}.\n` : "Snapshot local enregistré (aucun remote origin).\n");
    if (round.scope === "architecture") ctx.io.out(`Revue d'architecture : ${archLine(s.architecture)}.\n`);
    if (s.needsHuman) ctx.io.out(`Arbitrage humain nécessaire : ${s.needsHuman}.\n`);
    if (s.readyForPr) ctx.io.out(`Revue prête pour la PR : lr pr ${id}\n`);
  },

  threads(args, ctx) {
    const { values, positionals } = parse(args, { status: { type: "string" } });
    const id = reviewIdOf(positionals[0], ctx);
    const me = actorOf(values, ctx);
    const wanted = values.status?.split(",").map((s) => s.trim()) as ThreadStatus[] | undefined;
    for (const w of wanted ?? []) if (!THREAD_STATUSES.includes(w)) throw new UsageError(`Statut inconnu : ${w}`);
    const view = ctx.reviews.view(id, me);
    const list = view.threads.filter((t) => !wanted || wanted.includes(t.status));
    const manifest = view.manifest?.current.data;
    if (values.json) {
      return json(
        ctx,
        list.map((t) => ({
          id: `T${t.id}`,
          ...(t.target ? { target: t.target, label: targetLabel(t.target, manifest) } : {}),
          path: t.pos.path,
          side: t.side,
          line: t.pos.start,
          end: t.pos.end,
          outdated: t.pos.outdated,
          missing: t.pos.missing,
          kind: t.kind,
          status: t.status,
          draft: t.draft,
          author: t.author.name,
          snippet: t.snippet,
          comments: t.comments.map((c) => ({
            author: c.author.name,
            body: c.body,
            ...(c.action ? { action: c.action } : {}),
            ...(c.fixedIn ? { fixedIn: c.fixedIn } : {}),
            ...(c.suggestion !== undefined ? { suggestion: c.suggestion } : {}),
            draft: c.draft,
            at: c.at,
          })),
        })),
      );
    }
    if (!list.length) return ctx.io.out("Aucun fil.\n");
    for (const t of list) {
      const flags = [
        t.draft ? "brouillon" : "",
        t.pos.outdated ? "code modifié depuis" : "",
        // Le titre d'une cible absente du manifeste le signale déjà.
        t.pos.missing && !t.target ? "hors du diff" : "",
      ].filter(Boolean);
      const where = t.target
        ? targetLabel(t.target, manifest)
        : `${t.pos.path}:${t.pos.start}${t.pos.end !== t.pos.start ? "-" + t.pos.end : ""}`;
      ctx.io.out(
        `T${t.id}  ${STATUS_LABEL[t.status].padEnd(9)} ${KIND_LABEL[t.kind].padEnd(11)} ${where}` +
          `${flags.length ? "  (" + flags.join(", ") + ")" : ""}\n`,
      );
      for (const c of t.comments) {
        const label = c.action ? `[${ACTION_LABEL[c.action]}] ` : "";
        const body = c.body.split("\n")[0]!.slice(0, 140);
        ctx.io.out(`      ${c.author.name} : ${label}${body}${c.draft ? " (brouillon)" : ""}\n`);
      }
    }
  },

  feedback(args, ctx) {
    const { values, positionals } = parse(args, { round: { type: "string" }, all: { type: "boolean" } });
    const r = ctx.reviews.get(reviewIdOf(positionals[0], ctx));
    const me = actorOf(values, ctx);
    let rounds: Round[];
    if (values.round) {
      const rd = r.rounds.find((x) => x.id === Number(values.round));
      if (!rd) throw new UsageError(`Round ${values.round} introuvable.`);
      rounds = [rd];
    } else rounds = values.all ? r.rounds : ctx.reviews.inbox(r, me).rounds;
    ctx.reviews.markDelivered(r.id, me, rounds.filter((x) => x.author.name !== me.name));
    const items = rounds.map((x) => ({ round: x.id, author: x.author.name, verdict: x.verdict, role: x.role, markdown: ctx.reviews.feedback(r, x) }));
    if (values.json) return json(ctx, items);
    if (!items.length) return ctx.io.out("Aucune revue en attente de réponse de votre part.\n");
    ctx.io.out(items.map((x) => x.markdown).join("\n"));
  },

  async wait(args, ctx) {
    const { values, positionals } = parse(args, { for: { type: "string" }, timeout: { type: "string" }, interval: { type: "string" } });
    const id = reviewIdOf(positionals[0], ctx);
    const me = actorOf(values, ctx);
    const mode = values.for ?? "any";
    if (!["any", "round", "revision"].includes(mode)) throw new UsageError(`--for attend any, round ou revision (reçu : ${mode}).`);
    const timeout = seconds(values.timeout, 1800, "--timeout") * 1000;
    const interval = seconds(values.interval, 2, "--interval") * 1000;
    const started = Date.now();
    for (;;) {
      const r: Review = ctx.reviews.get(id);
      if (r.state !== "open") return report(ctx, values.json, { event: "closed", review: r.id }, `La revue #${r.id} est fermée.\n`);
      const inbox = ctx.reviews.inbox(r, me);
      const rounds = mode !== "revision" ? inbox.rounds : [];
      const revision = mode !== "round" ? inbox.revision : null;
      if (rounds.length || revision) {
        ctx.reviews.markDelivered(r.id, me, rounds);
        const s = summarize(r);
        const md = rounds.map((x) => ctx.reviews.feedback(r, x)).join("\n");
        const data = {
          event: rounds.length ? "round" : "revision",
          review: r.id,
          rounds: rounds.map((x) => ({ id: x.id, author: x.author.name, role: x.role, verdict: x.verdict, markdown: ctx.reviews.feedback(r, x) })),
          revision: revision ? { n: revision.n, head: revision.head } : null,
          summary: s,
        };
        const text = (md || "") + (revision ? `Nouvelle révision ${revision.n} (${short(revision.head)}).\n` : "");
        return report(ctx, values.json, data, text);
      }
      if (Date.now() - started >= timeout) {
        report(ctx, values.json, { event: "timeout", review: r.id }, `Rien de nouveau après ${Math.round(timeout / 1000)} s.\n`);
        return 124;
      }
      await sleep(Math.max(200, interval));
    }
  },

  close(args, ctx) {
    const { values, positionals } = parse(args, { undo: { type: "boolean" } });
    const id = reviewIdOf(positionals[0], ctx);
    const r = ctx.reviews.setState(id, values.undo ? "open" : "closed");
    if (values.json) return json(ctx, summarize(r));
    ctx.io.out(`Revue #${id} ${values.undo ? "rouverte" : "fermée"}.\n`);
  },

  push(args, ctx) {
    const { values, positionals } = parse(args, { all: { type: "boolean" }, remote: { type: "string" }, "no-remote": { type: "boolean" } });
    if (values.all && positionals.length) throw new UsageError("Attendu : [id] ou --all, pas les deux.");
    if (positionals.length > 1) throw new UsageError("Attendu : lr push [id | --all] [--remote <nom>] [--no-remote].");
    if (values.remote !== undefined && values["no-remote"]) throw new UsageError("--remote et --no-remote s'excluent.");
    const ids = values.all ? ctx.reviews.list().map((r) => r.id).sort((a, b) => a - b) : [reviewIdOf(positionals[0], ctx)];
    const report = new Share(ctx.reviews).push(ids, { remote: values.remote, noRemote: values["no-remote"] });
    if (values.json) json(ctx, report);
    else printPush(ctx, report, !values["no-remote"]);
    return report.errors.length ? 1 : 0;
  },

  pull(args, ctx) {
    const { values, positionals } = parse(args, { remote: { type: "string" } });
    if (positionals.length) throw new UsageError("Attendu : lr pull [--remote <nom>].");
    const report = new Share(ctx.reviews).pull({ remote: values.remote });
    if (values.json) return json(ctx, report);
    const ids = (l: { id: number }[]) => (l.length ? ` (${l.map((x) => `#${x.id}`).join(", ")})` : "");
    ctx.io.out(
      `${report.remote} : ${plural(report.imported.length, "revue importée", "revues importées")}${ids(report.imported)}, ` +
        `${plural(report.updated.length, "mise à jour", "mises à jour")}${ids(report.updated)}, ${plural(report.unchanged, "inchangée", "inchangées")}.\n`,
    );
    for (const e of report.errors) ctx.io.err(`lr : ${e.uid} ignorée : ${e.message}\n`);
    if (report.errors.length) return 1;
  },

  link(args, ctx) {
    const { values, positionals } = parse(args, {});
    if (positionals.length < 1 || positionals.length > 2) throw new UsageError("Attendu : lr link [id] <branche>.");
    const branch = positionals[positionals.length - 1]!;
    const id = reviewIdOf(positionals.length === 2 ? positionals[0] : undefined, ctx);
    const r = ctx.reviews.link(id, branch);
    if (values.json) return json(ctx, ctx.reviews.summary(r));
    ctx.io.out(`Revue #${r.id} rattachée à ${r.head} (révision ${r.revisions.at(-1)!.n}).\n`);
  },

  pr(args, ctx) {
    const { values, positionals } = parse(args, { "dry-run": { type: "boolean" }, force: { type: "boolean" } });
    const id = reviewIdOf(positionals[0], ctx);
    const r = ctx.reviews.get(id);
    const s = summarize(r);
    if (!s.readyForPr && !values.force) {
      throw new ReviewError(
        `La revue #${id} n'est pas prête : ${s.approvedBy.length ? "" : "aucune approbation sur la dernière révision, "}` +
          `${s.blocking} bloquant(s), ${s.counts.disputed} contesté(s). --force pour passer outre.`,
      );
    }
    const resolved = s.counts.resolved;
    const body =
      (r.description ? r.description + "\n\n" : "") +
      prManifest(r.manifests.at(-1)?.data) +
      `---\nRelu localement avec LoopReview : ${s.round} round(s), ${resolved} fil(s) résolu(s)` +
      (s.approvedBy.length ? `, approuvé par ${s.approvedBy.join(", ")}.` : ".");
    const cmd = ["pr", "create", "--base", r.base, "--head", r.head, "--title", r.title];
    if (values["dry-run"]) {
      if (values.json) return json(ctx, { command: ["gh", ...cmd, "--body-file", "<corps>"], body });
      ctx.io.out(`gh ${cmd.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")} --body-file <corps>\n\n${body}\n`);
      return;
    }
    const up = spawnSync("git", ["rev-parse", "--abbrev-ref", `${r.head}@{upstream}`], { cwd: ctx.reviews.root, windowsHide: true });
    if (up.status !== 0) throw new ReviewError(`La branche ${r.head} n'est pas poussée : git push -u origin ${r.head}`);
    const dir = mkdtempSync(join(tmpdir(), "lr-pr-"));
    const file = join(dir, "body.md");
    writeFileSync(file, body);
    try {
      const res = spawnSync("gh", [...cmd, "--body-file", file], { cwd: ctx.reviews.root, encoding: "utf8", windowsHide: true });
      if (res.error) throw new ReviewError(`Impossible de lancer gh : ${res.error.message}`);
      if (res.status !== 0) throw new ReviewError(res.stderr.trim() || "gh pr create a échoué.");
      const url = res.stdout.trim().split("\n").pop() ?? "";
      if (values.json) return json(ctx, { url });
      ctx.io.out(`Pull request créée : ${url}\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};

interface CommentValues {
  as?: string;
  human?: boolean;
  json?: boolean;
  body?: string;
  "body-file"?: string;
  kind?: string;
  suggestion?: string;
  "suggestion-file"?: string;
  old?: boolean;
  quote?: string;
}

/** lr comment [id] @<cible> : fil sur un bloc du manifeste courant. */
function commentTarget(ctx: Ctx, values: CommentValues, idArg: string | undefined, loc: string) {
  const target = parseTarget(loc);
  if (!target) {
    throw new UsageError(`Cible invalide : ${loc} (attendu : @summary, @attention:<i>, @media:<id>, @component:<id> ou @node:<schéma>/<nœud>).`);
  }
  for (const opt of ["old", "suggestion", "suggestion-file", "quote"] as const) {
    if (values[opt] !== undefined) throw new UsageError(`--${opt} ne s'applique pas à un fil sur le manifeste.`);
  }
  const id = reviewIdOf(idArg, ctx);
  const t = ctx.reviews.addThread(id, actorOf(values, ctx), {
    target,
    kind: values.kind as Kind | undefined,
    body: textOf(ctx, values.body, values["body-file"]) ?? "",
  });
  if (values.json) return json(ctx, t);
  const label = targetLabel(target, ctx.reviews.manifest(id)?.data);
  ctx.io.out(`Brouillon T${t.id} ajouté (${KIND_LABEL[t.kind]}, ${label}). Envoyez avec « lr submit ${id} ».\n`);
}

function done(ctx: Ctx, asJson: boolean | undefined, res: { thread: { status: ThreadStatus }; comment: unknown }, id: number, tid: number) {
  if (asJson) return json(ctx, res);
  ctx.io.out(`T${tid} : ${STATUS_LABEL[res.thread.status]}. Réponse en brouillon : envoyez avec « lr submit ${id} ».\n`);
}

function report(ctx: Ctx, asJson: boolean | undefined, data: unknown, text: string) {
  if (asJson) json(ctx, data);
  else ctx.io.out(text);
  return 0;
}

function printPush(ctx: Ctx, report: PushReport, wantedRemote: boolean) {
  if (!report.remote && wantedRemote) ctx.io.out("Aucun remote origin : snapshots enregistrés localement seulement (--remote <nom> pour en choisir un).\n");
  for (const x of report.results) {
    const what = [
      x.merged ? `fusionnée avec ${report.remote}` : "",
      x.pushed ? `poussée vers ${report.remote}` : report.remote ? "déjà à jour sur " + report.remote : x.written ? "snapshot enregistré" : "snapshot inchangé",
    ].filter(Boolean);
    ctx.io.out(`#${x.id} (${x.uid}) : ${what.join(", ")} · refs/loopreview/${x.uid} = ${short(x.commit)}\n`);
  }
  for (const e of report.errors) ctx.io.err(`lr : #${e.id} non poussée : ${e.message}\n`);
}

/** git config loopreview.autopush true : lr submit pousse la revue. Un échec n'annule pas l'envoi. */
function autopush(ctx: Ctx, id: number): { remote: string | null } | { error: string } | null {
  if (!g.configBool(ctx.reviews.root, "loopreview.autopush")) return null;
  const fail = (message: string) => {
    ctx.io.err(`lr : attention, envoi fait mais push automatique impossible : ${message}\n`);
    return { error: message };
  };
  try {
    // Un refus du remote revient dans `errors` (push() isole chaque revue), pas en exception.
    const pushed = new Share(ctx.reviews).push([id]);
    if (pushed.errors.length) return fail(pushed.errors[0]!.message);
    return { remote: pushed.remote };
  } catch (e) {
    return fail((e as Error).message);
  }
}
