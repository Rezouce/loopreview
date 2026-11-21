import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { Agents, type OwnerPublishResult, type ReviewerPublishResult } from "../core/agents.ts";
import { buildContext } from "../core/context.ts";
import { VERDICT_LABEL } from "../core/feedback.ts";
import * as g from "../core/git.ts";
import { parseNotify } from "../core/keys.ts";
import type { Actor, ReviewSummary } from "../core/model.ts";
import { deliveryLines, Notifier, type DeliveryOptions, type DeliveryReport } from "../core/notify.ts";
import { createPr, planPr } from "../core/pr.ts";
import { configDir, Projects } from "../core/projects.ts";
import { ReviewError, Reviews } from "../core/reviews.ts";
import { installedBin, installMode, npm, npmFailure, npmLatest, runCommand, type Exec } from "../core/selfupdate.ts";
import { Share, type SyncReport } from "../core/share.ts";
import { isNewer, PACKAGE, parseVersion, updateCheckDisabled, UpdateWatcher, writeCache } from "../core/update.ts";
import { packageRoot, VERSION } from "../core/version.ts";
import { USAGE } from "./usage.ts";

export interface Io {
  cwd: string;
  env: Record<string, string | undefined>;
  out: (s: string) => void;
  err: (s: string) => void;
  stdin?: () => string;
  /** Home folder (~), where ~/.claude and ~/.codex live: injected by tests. */
  home?: string;
  /**
   * Starts the web server (injected so the CLI tests don't load the server). Once the server is
   * listening, it calls `updates.start()` (null: check disabled).
   */
  serve?: (opts: { projects: Projects; me: Actor | undefined; port: number; open: boolean; project: string | null; updates: UpdateWatcher | null }) => Promise<void>;
  /** Notification delays (tests shorten them). */
  delivery?: DeliveryOptions;
  /** Runs npm and the new lr for self-update (tests replace it: no real command). */
  exec?: Exec;
  /** Folder of the installed package, for self-update (default: the one that holds this code). */
  installDir?: string;
  /** Clock (update check). */
  now?: () => number;
}

export class UsageError extends Error {}

type Opts = NonNullable<ParseArgsConfig["options"]>;

const COMMON = {
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies Opts;

/** Options of each command (on top of --json and --help). The skills cite only these. */
export const COMMAND_OPTIONS = {
  publish: { key: { type: "string" }, file: { type: "string" }, notify: { type: "string" }, name: { type: "string" }, branch: { type: "string" } },
  "start-reviewing": { notify: { type: "string" }, name: { type: "string" }, mission: { type: "string" } },
  resume: { key: { type: "string" }, notify: { type: "string" } },
  "stop-reviewing": { key: { type: "string" } },
  close: { key: { type: "string" }, undo: { type: "boolean" } },
  "create-pr": { key: { type: "string" }, "dry-run": { type: "boolean" } },
  "install-skills": { global: { type: "boolean" }, local: { type: "boolean" }, dir: { type: "string" }, for: { type: "string" } },
  "self-update": { force: { type: "boolean" } },
  serve: { port: { type: "string" }, "no-open": { type: "boolean" } },
  sync: { remote: { type: "string" } },
  help: {},
  version: {},
} as const satisfies Record<string, Opts>;

export const COMMON_OPTIONS = Object.keys(COMMON);
export const COMMAND_NAMES = Object.keys(COMMAND_OPTIONS);

function parse<O extends Opts>(args: string[], options: O) {
  try {
    return parseArgs({ args, options: { ...COMMON, ...options }, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

const short = (sha: string) => sha.slice(0, 8);
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export async function main(argv: string[], io: Io): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
      io.out(USAGE);
      return 0;
    }
    if (cmd === "version" || cmd === "--version") {
      io.out(`${VERSION}\n`);
      return 0;
    }
    const handler = Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : undefined;
    if (!handler) throw new UsageError(`Unknown command: ${cmd}. Commands: ${COMMAND_NAMES.join(", ")}. See "lr help".`);
    if (rest.includes("--help") || rest.includes("-h")) {
      io.out(USAGE);
      return 0;
    }
    let reviews: Reviews | undefined;
    const ctx: Ctx = {
      io,
      // Built on demand: "lr serve" and "lr install-skills" must work outside a repository.
      get reviews() {
        return (reviews ??= new Reviews(io.cwd));
      },
      get agents() {
        return new Agents(this.reviews);
      },
      get notifier() {
        return new Notifier(this.reviews, io.delivery);
      },
      projects: new Projects(configDir(io.env)),
    };
    const code = await handler(rest, ctx);
    return typeof code === "number" ? code : 0;
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`lr: ${e.message}\n`);
      return 2;
    }
    if (e instanceof ReviewError || e instanceof g.GitError || e instanceof Error) {
      io.err(`lr: ${e.message}\n`);
      return 1;
    }
    throw e;
  }
}

interface Ctx {
  io: Io;
  readonly reviews: Reviews;
  readonly agents: Agents;
  readonly notifier: Notifier;
  projects: Projects;
}

type Handler = (args: string[], ctx: Ctx) => Promise<number | void> | number | void;

/* ---------- helpers ---------- */

/** Adds the current repository to the UI's project list (silent outside a repository). */
function registerCwd(ctx: Ctx): string | null {
  try {
    return ctx.projects.add(ctx.io.cwd).project.id;
  } catch {
    return null;
  }
}

function json(ctx: Ctx, data: unknown) {
  ctx.io.out(JSON.stringify(data, null, 2) + "\n");
}

function noPositionals(positionals: string[], usage: string) {
  if (positionals.length) throw new UsageError(`Extra argument: ${positionals[0]} (expected: ${usage}).`);
}

/** The JSON file of lr publish ("-": standard input). Media paths are relative to its folder. */
function readPayload(ctx: Ctx, file: string): { data: unknown; baseDir: string } {
  const fromStdin = file === "-";
  const path = fromStdin ? null : resolve(ctx.io.cwd, file);
  let text: string;
  try {
    text = path ? readFileSync(path, "utf8") : (ctx.io.stdin?.() ?? readFileSync(0, "utf8"));
  } catch (e) {
    throw new ReviewError(`Cannot read ${file}: ${(e as Error).message}`);
  }
  try {
    return { data: JSON.parse(text.replace(/^﻿/, "")), baseDir: path ? dirname(path) : ctx.io.cwd };
  } catch (e) {
    throw new ReviewError(`${file}: unreadable JSON (${(e as Error).message}). Nothing was saved.`);
  }
}

/**
 * Sends the notifications of an event already saved. An unexpected error (storage locked…) is
 * reported without failing the command: what it saved stays saved.
 */
async function tell(ctx: Ctx, send: () => Promise<DeliveryReport[]>): Promise<DeliveryReport[]> {
  try {
    return await send();
  } catch (e) {
    ctx.io.err(`lr: warning, notifications not sent: ${(e as Error).message}\n`);
    return [];
  }
}

/** Contact: --notify, otherwise LR_NOTIFY. */
const notifyOf = (ctx: Ctx, value: string | undefined, role: "owner" | "reviewer") => parseNotify(value ?? ctx.io.env.LR_NOTIFY, role);

function warn(ctx: Ctx, warnings: { path: string; message: string }[]) {
  for (const w of warnings) ctx.io.err(`lr: warning, ${w.path}: ${w.message}\n`);
}

/** State in two lines: ready or why not, human decision. */
function stateLines(s: ReviewSummary): string {
  return `Ready for PR: ${s.readyForPr ? "yes" : `no (${s.notReady})`}\n` + (s.needsHuman ? `Human decision needed: ${s.needsHuman}\n` : "");
}

function nextLines(next: { text: string; command: string | null }): string {
  return `\nNext step: ${next.text}${next.command ? `\n  ${next.command}` : ""}\n`;
}

/** Folder of the skills shipped with lr: at the package root (for dist/lr.js as for src/cli/main.ts). */
function skillsSource(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(dir, "skills", "loopreview-owner", "SKILL.md"))) return join(dir, "skills");
    dir = dirname(dir);
  }
  throw new ReviewError("Skills not found next to lr (skills/ folder of the package).");
}

export const SKILLS = ["loopreview-owner", "loopreview-reviewer"];

/* ---------- commands ---------- */

const COMMANDS: Record<string, Handler> = {
  async serve(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS.serve);
    noPositionals(positionals, "lr serve [--port 4747] [--no-open]");
    const io = ctx.io;
    if (!io.serve) throw new Error("Server unavailable.");
    const port = values.port ? Number(values.port) : 4747;
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError(`Invalid port: ${values.port}`);
    // Only lr serve checks for updates: agent commands never mention them.
    const updates = updateCheckDisabled(io.env)
      ? null
      : new UpdateWatcher({ env: io.env, current: VERSION, now: io.now, announce: (u) => io.out(`Version ${u.latest} available: lr self-update\n`) });
    try {
      // In the UI, it is always a human who acts, with git's user.name identity.
      await io.serve({ projects: ctx.projects, me: undefined, port, open: !values["no-open"], project: registerCwd(ctx), updates });
    } finally {
      updates?.stop();
    }
  },

  async publish(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS.publish);
    noPositionals(positionals, "lr publish --key K --file p.json, or lr publish --file p.json --notify <contact> to create the review");
    if (!values.file) throw new UsageError('--file is required: the JSON file to publish ("-" for standard input).');
    if (values.key === undefined) {
      if (values.branch !== undefined) throw new UsageError("--branch goes with --key: it attaches an existing review to the current branch.");
      const notify = notifyOf(ctx, values.notify, "owner");
      const { data, baseDir } = readPayload(ctx, values.file);
      const res = ctx.agents.create({ payload: data, baseDir, notify, name: values.name });
      warn(ctx, res.warnings);
      registerCwd(ctx);
      const r = res.review;
      const s = ctx.reviews.summary(r);
      const rev = r.revisions.at(-1)!;
      const m = r.manifests.at(-1)!;
      if (values.json) {
        return json(ctx, {
          id: r.id,
          uid: r.uid,
          title: r.title,
          head: r.head,
          base: r.base,
          baseDefaulted: res.baseDefaulted,
          role: "owner",
          name: res.participant.name,
          pid: res.participant.pid,
          key: res.key,
          publication: { n: 1, revision: rev.n, head: rev.head },
          manifest: { version: m.n, review: m.data.review },
          summary: s,
          warnings: res.warnings,
        });
      }
      ctx.io.out(
        `Review #${r.id} created: ${r.head} → ${r.base}${res.baseDefaulted ? " (base: the repository's default branch)" : ""} · "${r.title}" · uid ${r.uid}\n` +
          `Publication 1/${r.maxRounds}: revision ${rev.n} (${short(rev.head)}), manifest version ${m.n} (${m.data.review} review).\n\n` +
          `Your owner key. Keep it: all your next commands take it (--key), and no one else may use it.\n` +
          `  ${res.key}\n\n` +
          `Next step: launch one or more reviewers (subagents), each with:\n` +
          `  lr start-reviewing ${r.uid} --notify owner      (ephemeral subagent: you will relaunch it with lr resume)\n` +
          `  lr start-reviewing ${r.uid} --notify <contact>  (reachable agent: url:… or cmd:…)\n` +
          `Add --mission "<text>" to give a reviewer the focus the user asked for (regressions, UI tests, performance…).\n`,
      );
      return;
    }
    if (values.notify !== undefined) throw new UsageError("--notify is only for creating the review; to change the contact: lr resume --key K --notify <contact>.");
    if (values.name !== undefined) throw new UsageError("--name is only for creating the review (lr publish without --key) or joining it (lr start-reviewing).");
    const ref = ctx.agents.key(values.key);
    const { data, baseDir } = readPayload(ctx, values.file);
    const res = ctx.agents.publish(ref, data, baseDir, { branch: values.branch });
    if (res.role === "owner") warn(ctx, res.warnings);
    // After the write: owner publication → active reviewers; reviewer round → owner.
    const notifications = await tell(ctx, () => ctx.notifier.send(res.review.id, { event: res.role === "owner" ? "publication" : "review", round: res.round }));
    const after = ctx.agents.key(ref.key);
    const context = buildContext(ctx.reviews, after);
    const s = context.data.summary;
    if (res.role === "owner") {
      if (values.json) return json(ctx, { ...ownerJson(res), summary: s, notifications, next: context.data.next });
      ctx.io.out(ownerText(res, s) + deliveryLines(notifications) + stateLines(s) + nextLines(context.data.next));
      return;
    }
    if (values.json) return json(ctx, { ...reviewerJson(res), summary: s, notifications, next: context.data.next });
    ctx.io.out(reviewerText(res) + deliveryLines(notifications) + stateLines(s) + nextLines(context.data.next));
  },

  "start-reviewing"(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS["start-reviewing"]);
    if (positionals.length !== 1) throw new UsageError("Expected: lr start-reviewing <id> --notify <contact> [--name n] [--mission <text>] (<id>: number, uid or uid prefix).");
    const id = positionals[0]!;
    if (!/^#?\d+$/.test(id) && !/^[a-z2-7]{4,10}$/i.test(id)) throw new UsageError(`Invalid review: ${id} (expected: a number, a uid or a uid prefix of at least 4 characters).`);
    const notify = notifyOf(ctx, values.notify, "reviewer");
    const ref = ctx.agents.startReviewing(id, notify, values.name, values.mission);
    const context = buildContext(ctx.reviews, ref);
    if (values.json) return json(ctx, context.data);
    ctx.io.out(
      `You are reviewing review #${ref.review.id} as "${ref.participant.name}".\n` +
        `Your reviewer key. Keep it: all your next commands take it (--key).\n  ${ref.key}\n\n` +
        context.markdown,
    );
  },

  resume(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS.resume);
    noPositionals(positionals, "lr resume --key K [--notify <contact>]");
    // Only an explicit --notify changes the contact: LR_NOTIFY, inherited from another session, does not silently replace it.
    const key = ctx.agents.key(values.key);
    const notify = values.notify === undefined ? undefined : parseNotify(values.notify, key.participant.role);
    const ref = ctx.agents.resume(key.key, notify);
    const context = buildContext(ctx.reviews, ref);
    if (values.json) return json(ctx, context.data);
    if (notify) ctx.io.out(`Contact updated: ${context.data.you.notify}\n\n`);
    ctx.io.out(context.markdown);
  },

  async "stop-reviewing"(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS["stop-reviewing"]);
    noPositionals(positionals, "lr stop-reviewing --key K");
    const ref = ctx.agents.stopReviewing(ctx.agents.key(values.key));
    const notifications = await tell(ctx, () => ctx.notifier.send(ref.review.id, { event: "stopped", pid: ref.participant.pid }));
    const s = ctx.reviews.summary(ref.review);
    if (values.json) return json(ctx, { review: ref.review.id, name: ref.participant.name, stopped: ref.participant.stopped, summary: s, notifications });
    ctx.io.out(
      `You are no longer reviewing review #${ref.review.id} ("${ref.participant.name}"). Your key now only accepts lr resume.\n` +
        deliveryLines(notifications) +
        (s.needsHuman ? `Human decision needed: ${s.needsHuman}\n` : ""),
    );
  },

  close(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS.close);
    noPositionals(positionals, "lr close --key K [--undo]");
    const r = ctx.agents.close(ctx.agents.key(values.key), !!values.undo);
    if (values.json) return json(ctx, ctx.reviews.summary(r));
    ctx.io.out(`Review #${r.id} ${values.undo ? "reopened" : "closed"}.\n`);
  },

  "create-pr"(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS["create-pr"]);
    noPositionals(positionals, "lr create-pr --key K [--dry-run]");
    const ref = ctx.agents.key(values.key);
    if (ref.participant.role !== "owner") throw new ReviewError("create-pr is for the owner only.", 403);
    const r = ref.review;
    if (values["dry-run"]) {
      const plan = planPr(ctx.reviews, r);
      if (values.json) return json(ctx, { command: ["gh", ...plan.args, "--body-file", "<body>"], body: plan.body, branchPushed: plan.notPushed === null });
      ctx.io.out(`${plan.command}\n\n${plan.body}\n` + (plan.notPushed ? `\nBefore creating it: ${plan.notPushed}\n` : ""));
      return;
    }
    // The PR exists: a failure to share the review is reported, not rolled back.
    const { url, share } = createPr(ctx.reviews, r);
    if ("error" in share) ctx.io.err(`lr: warning, PR created but review not pushed: ${share.error} (run lr sync again)\n`);
    if (values.json) return json(ctx, { url, share });
    ctx.io.out(`Pull request created: ${url}\n` + ("remote" in share ? (share.remote ? `Review pushed to ${share.remote}.\n` : "Review saved locally (no origin remote).\n") : ""));
  },

  async sync(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS.sync);
    noPositionals(positionals, "lr sync [--remote origin]");
    const before = ctx.notifier.marks();
    const report = new Share(ctx.reviews).sync({ remote: values.remote });
    // The participants on this machine learn what came in from elsewhere (publication, round, stop).
    const notifications = await tell(ctx, () => ctx.notifier.afterImport(before));
    const errors = [...(report.pulled?.errors ?? []).map((e) => `${e.uid} skipped: ${e.message}`), ...report.pushed.errors.map((e) => `#${e.id} not pushed: ${e.message}`)];
    if (values.json) json(ctx, { ...report, notifications });
    else {
      printSync(ctx, report);
      ctx.io.out(deliveryLines(notifications));
    }
    for (const e of errors) ctx.io.err(`lr: ${e}\n`);
    return errors.length ? 1 : 0;
  },

  "install-skills"(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS["install-skills"]);
    noPositionals(positionals, "lr install-skills [--global | --local] [--dir d]");
    if (values.for !== undefined) {
      throw new UsageError(
        "--for was removed: lr install-skills now installs for every harness at once (.claude/skills for Claude Code, " +
          ".agents/skills for Codex, Gemini CLI, OpenCode, Cursor…). Use --global (default) or --local.",
      );
    }
    if ([values.global, values.local, values.dir !== undefined].filter(Boolean).length > 1) {
      throw new UsageError("--global, --local and --dir are mutually exclusive.");
    }
    const home = ctx.io.home ?? homedir();
    const scope = values.dir !== undefined ? "dir" : values.local ? "local" : "global";
    const dir = values.dir === undefined ? null : resolve(ctx.io.cwd, values.dir);
    // An earlier lr self-update asks the new binary for --dir ~/.codex/skills, a folder Codex no
    // longer reads: install into ~/.agents/skills instead, and retire the old target.
    const legacy = dir !== null && samePath(dir, legacySkillDir(home));
    const targets = dir === null ? skillHomes(scope === "local" ? ctx.io.cwd : home) : [legacy ? join(home, ".agents", "skills") : dir];
    const src = skillsSource();
    const written: string[] = [];
    for (const target of targets) {
      for (const name of SKILLS) {
        const dest = join(target, name);
        rmSync(dest, { recursive: true, force: true });
        mkdirSync(target, { recursive: true });
        cpSync(join(src, name), dest, { recursive: true });
        written.push(join(dest, "SKILL.md"));
      }
    }
    const retire = scope === "global" || legacy;
    const removed = retire ? removeLegacySkills(home) : [];
    rememberSkillTargets(ctx, targets, retire ? legacySkillDir(home) : null);
    if (values.json) return json(ctx, { scope, written, removed });
    const where = (t: string) => (t.endsWith(join(".claude", "skills")) ? " (Claude Code)" : t.endsWith(join(".agents", "skills")) ? " (Codex, Gemini CLI, OpenCode, Cursor…)" : "");
    ctx.io.out(
      `Skills installed${scope === "dir" ? "" : ` (${scope})`}:
` +
        targets.map((t) => `  ${t}${where(t)}
${SKILLS.map((n) => `    ${n}
`).join("")}`).join("") +
        (removed.length ? `Old copies removed (Codex no longer reads ~/.codex/skills):
${removed.map((d) => `  ${d}
`).join("")}` : ""),
    );
  },

  async "self-update"(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS["self-update"]);
    noPositionals(positionals, "lr self-update [--force]");
    const io = ctx.io;
    const exec = io.exec ?? runCommand;
    const say = (s: string) => {
      if (!values.json) io.out(s);
    };
    const root = io.installDir ?? packageRoot();
    if (!root) throw new ReviewError("LoopReview installation not found (no package.json next to lr).");
    const mode = installMode(root, exec, io.env);
    if (mode.kind === "dev") {
      throw new ReviewError(
        `${mode.root} is a development install (git clone or npm link): lr self-update only updates the global npm install.\n` +
          `To update this folder:\n  cd ${mode.root}\n  git pull\n  npm install\n  npm run build\nthen lr install-skills to reinstall the skills.`,
      );
    }
    if (mode.kind === "local") {
      throw new ReviewError(
        `lr runs from ${mode.root}, not from the global npm install (${mode.npmRoot}): npm install -g would not update it.\n` +
          `Install LoopReview globally (npm install -g ${PACKAGE}), or update the project that contains it.`,
      );
    }
    const before = VERSION;
    // The version comes from npm itself: same registry, proxy and authentication as the install.
    let latest: string | null = null;
    try {
      latest = npmLatest(exec, io.env);
      writeCache(io.env, { checkedAt: new Date((io.now ?? Date.now)()).toISOString(), latest });
    } catch (e) {
      if (!values.force) throw new ReviewError(`Latest version unknown (${(e as Error).message}): check the npm configuration (registry, proxy), or run again with --force.`);
    }
    if (latest && !values.force && !isNewer(latest, before)) {
      if (values.json) return json(ctx, { updated: false, before, latest, after: before, skills: [] });
      io.out(`LoopReview is up to date (version ${before}).\n`);
      return;
    }
    say(`Updating LoopReview ${before} → ${latest ?? "latest"}: npm install -g ${PACKAGE}@latest\n`);
    const res = npm(exec, ["install", "-g", `${PACKAGE}@latest`], io.env);
    if (res.error || res.status !== 0) throw new ReviewError(`npm install -g ${PACKAGE}@latest failed: ${npmFailure(res)}`);
    // The new binary, run separately: the code in memory is the old version's.
    const bin = installedBin(mode.npmRoot);
    const v = exec(process.execPath, [bin, "--version"], { env: io.env });
    const after = v.status === 0 && !v.error && parseVersion(v.stdout.trim()) ? v.stdout.trim() : null;
    // npm succeeded, but the installed version is not the announced one: don't claim success.
    if (latest && isNewer(latest, before) && (!after || !isNewer(after, before))) {
      throw new ReviewError(
        `npm install -g ${PACKAGE}@latest succeeded, but ${bin} ${after ? `is still at version ${after}` : "does not report its version"} (npm announced ${latest}).\n` +
          `Possible causes: a registry or mirror that is behind (npm config get registry), insufficient rights on ${mode.npmRoot} ` +
          `(administrator terminal or sudo), or a Node install other than the one on the PATH. Nothing else was changed.`,
      );
    }
    say(after === before ? `LoopReview reinstalled (version ${before})\n` : `LoopReview ${before} → ${after ?? "unknown version"}\n`);
    // A target whose parent folder is gone (~/.codex deleted…) is not recreated.
    // ~/.codex/skills (earlier versions of lr) becomes ~/.agents/skills, which Codex reads now.
    const home = io.home ?? homedir();
    const legacy = legacySkillDir(home);
    const remembered = skillTargets(io.env);
    const known = remembered.some((t) => samePath(t, legacy))
      ? [...new Set(remembered.map((t) => (samePath(t, legacy) ? join(home, ".agents", "skills") : t)))]
      : remembered;
    if (known !== remembered) {
      mkdirSync(join(home, ".agents"), { recursive: true });
      saveSkillTargets(io.env, known);
      removeLegacySkills(home);
    }
    const gone = known.filter((dir) => !existsSync(dirname(dir)));
    if (gone.length) saveSkillTargets(io.env, known.filter((dir) => !gone.includes(dir)));
    const skills = known
      .filter((dir) => !gone.includes(dir))
      .map((dir) => {
        const r = exec(process.execPath, [bin, "install-skills", "--dir", dir], { env: io.env });
        const error = r.error ? r.error.message : r.status !== 0 ? r.stderr.trim() || `code ${r.status}` : null;
        return { dir, ok: error === null, ...(error === null ? {} : { error }) };
      });
    if (values.json) json(ctx, { updated: after !== before, before, latest, after, skills, removed: gone });
    else {
      if (skills.length) io.out(`Skills reinstalled:\n${skills.map((s) => `  ${s.dir}${s.ok ? "" : `: failed (${s.error})`}\n`).join("")}`);
      else if (!gone.length) io.out("No skills to reinstall (lr install-skills to install them).\n");
      if (gone.length) io.out(`Targets skipped and removed from skills.json (parent folder gone):\n${gone.map((d) => `  ${d}\n`).join("")}`);
    }
    return skills.every((s) => s.ok) ? 0 : 1;
  },
};

/**
 * Where the skills go so that every harness finds them, under a home folder (global) or the
 * current folder (local): `.claude/skills` for Claude Code (OpenCode and Cursor read it too), and
 * `.agents/skills`, the shared location of Codex, Gemini CLI, OpenCode, Cursor and others.
 */
function skillHomes(base: string): string[] {
  return [join(base, ".claude", "skills"), join(base, ".agents", "skills")];
}

/** Codex used to read ~/.codex/skills: earlier versions of lr installed there. */
const legacySkillDir = (home: string) => join(home, ".codex", "skills");

/** Removes the copies an earlier lr left in ~/.codex/skills, so no stale skill stays around. */
function removeLegacySkills(home: string): string[] {
  const removed: string[] = [];
  for (const name of SKILLS) {
    const dir = join(legacySkillDir(home), name);
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
      removed.push(dir);
    }
  }
  return removed;
}

/** Targets of the skills already installed (~/.loopreview/skills.json). */
function skillTargets(env: Io["env"]): string[] {
  try {
    const d = JSON.parse(readFileSync(join(configDir(env), "skills.json"), "utf8"));
    if (Array.isArray(d.targets)) return d.targets.filter((x: unknown) => typeof x === "string");
  } catch {}
  return [];
}

function saveSkillTargets(env: Io["env"], targets: string[]) {
  const dir = configDir(env);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "skills.json"), JSON.stringify({ targets }, null, 1));
}

/** Targets of the installed skills, so that lr self-update reinstalls them. */
function rememberSkillTargets(ctx: Ctx, targets: string[], retired: string | null) {
  const kept = skillTargets(ctx.io.env).filter((t) => retired === null || !samePath(t, retired));
  saveSkillTargets(ctx.io.env, [...new Set([...kept, ...targets])]);
}

/** Two absolute paths name the same folder (case-insensitive on Windows and macOS). */
function samePath(a: string, b: string): boolean {
  const norm = (p: string) => (process.platform === "linux" ? resolve(p) : resolve(p).toLowerCase());
  return norm(a) === norm(b);
}

function ownerJson(res: OwnerPublishResult) {
  return {
    role: "owner",
    review: res.review.id,
    publication: res.round,
    manifest: res.manifest ? { version: res.manifest.n, review: res.manifest.data.review } : null,
    replies: res.replies,
    linked: res.linked,
    warnings: res.warnings,
  };
}

function ownerText(res: OwnerPublishResult, s: ReviewSummary): string {
  const rev = res.review.revisions.find((x) => x.n === res.round.revision)!;
  const parts = [
    res.manifest ? `manifest version ${res.manifest.n} (${res.manifest.data.review} review)` : "",
    res.replies ? plural(res.replies, "reply", "replies") : "",
    res.linked ? `review attached to ${res.linked}` : "",
  ].filter(Boolean);
  return `Publication ${s.round}/${s.maxRounds} saved: revision ${rev.n} (${short(rev.head)})${parts.length ? ", " + parts.join(", ") : ""}.\n`;
}

function reviewerJson(res: ReviewerPublishResult) {
  return { role: "reviewer", review: res.review.id, round: res.round, threads: res.threads.map((t) => `T${t.id}`), replies: res.replies };
}

function reviewerText(res: ReviewerPublishResult): string {
  const t = res.threads;
  return (
    `Round sent: ${VERDICT_LABEL[res.round.verdict].toLowerCase()} on revision ${res.round.revision}, ` +
    `${plural(t.length, "thread")}${t.length ? ` (${t.map((x) => `T${x.id}`).join(", ")})` : ""}, ${plural(res.replies, "reply", "replies")}.\n`
  );
}

function printSync(ctx: Ctx, report: SyncReport) {
  const ids = (l: { id: number }[]) => (l.length ? ` (${l.map((x) => `#${x.id}`).join(", ")})` : "");
  if (!report.remote) ctx.io.out("No origin remote: snapshots saved locally only (--remote <name> to choose one).\n");
  if (report.pulled) {
    const p = report.pulled;
    ctx.io.out(
      `Fetched from ${p.remote}: ${plural(p.imported.length, "review imported", "reviews imported")}${ids(p.imported)}, ` +
        `${plural(p.updated.length, "updated", "updated")}${ids(p.updated)}, ${plural(p.unchanged, "unchanged", "unchanged")}.\n`,
    );
  }
  for (const x of report.pushed.results) {
    const what = [
      x.merged ? `merged with ${report.remote}` : "",
      x.pushed ? `pushed to ${report.remote}` : report.remote ? "already up to date on " + report.remote : x.written ? "snapshot saved" : "snapshot unchanged",
    ].filter(Boolean);
    ctx.io.out(`#${x.id} (${x.uid}): ${what.join(", ")} · refs/loopreview/${x.uid} = ${short(x.commit)}\n`);
  }
}

