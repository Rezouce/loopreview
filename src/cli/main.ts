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
  /** Dossier personnel (~), où vivent ~/.claude et ~/.codex : injecté par les tests. */
  home?: string;
  /**
   * Lance le serveur web (injecté pour ne pas charger le serveur dans les tests de la CLI). Une fois
   * le serveur à l'écoute, il appelle `updates.start()` (null : vérification désactivée).
   */
  serve?: (opts: { projects: Projects; me: Actor | undefined; port: number; open: boolean; project: string | null; updates: UpdateWatcher | null }) => Promise<void>;
  /** Délais des notifications (les tests les raccourcissent). */
  delivery?: DeliveryOptions;
  /** Lance npm et le nouveau lr pour self-update (les tests le remplacent : aucune commande réelle). */
  exec?: Exec;
  /** Dossier du paquet installé, pour self-update (par défaut : celui qui contient ce code). */
  installDir?: string;
  /** Horloge (vérification des mises à jour). */
  now?: () => number;
}

export class UsageError extends Error {}

type Opts = NonNullable<ParseArgsConfig["options"]>;

const COMMON = {
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies Opts;

/** Options de chaque commande (en plus de --json et --help). Les skills ne citent que celles-ci. */
export const COMMAND_OPTIONS = {
  publish: { key: { type: "string" }, file: { type: "string" }, notify: { type: "string" }, name: { type: "string" }, branch: { type: "string" } },
  "start-reviewing": { notify: { type: "string" }, name: { type: "string" } },
  resume: { key: { type: "string" }, notify: { type: "string" } },
  "stop-reviewing": { key: { type: "string" } },
  close: { key: { type: "string" }, undo: { type: "boolean" } },
  "create-pr": { key: { type: "string" }, "dry-run": { type: "boolean" } },
  "install-skills": { for: { type: "string" }, dir: { type: "string" } },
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
const plural = (n: number, one: string, many = one + "s") => `${n} ${n > 1 ? many : one}`;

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
    if (!handler) throw new UsageError(`Commande inconnue : ${cmd}. Commandes : ${COMMAND_NAMES.join(", ")}. Voir « lr help ».`);
    if (rest.includes("--help") || rest.includes("-h")) {
      io.out(USAGE);
      return 0;
    }
    let reviews: Reviews | undefined;
    const ctx: Ctx = {
      io,
      // Construit à la demande : « lr serve » et « lr install-skills » doivent marcher hors d’un dépôt.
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
  readonly agents: Agents;
  readonly notifier: Notifier;
  projects: Projects;
}

type Handler = (args: string[], ctx: Ctx) => Promise<number | void> | number | void;

/* ---------- helpers ---------- */

/** Ajoute le dépôt courant à la liste des projets de l’interface (silencieux hors d’un dépôt). */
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
  if (positionals.length) throw new UsageError(`Argument en trop : ${positionals[0]} (attendu : ${usage}).`);
}

/** Le fichier JSON de lr publish (« - » : l'entrée standard). Les chemins des médias sont relatifs à son dossier. */
function readPayload(ctx: Ctx, file: string): { data: unknown; baseDir: string } {
  const fromStdin = file === "-";
  const path = fromStdin ? null : resolve(ctx.io.cwd, file);
  let text: string;
  try {
    text = path ? readFileSync(path, "utf8") : (ctx.io.stdin?.() ?? readFileSync(0, "utf8"));
  } catch (e) {
    throw new ReviewError(`Impossible de lire ${file} : ${(e as Error).message}`);
  }
  try {
    return { data: JSON.parse(text.replace(/^﻿/, "")), baseDir: path ? dirname(path) : ctx.io.cwd };
  } catch (e) {
    throw new ReviewError(`${file} : JSON illisible (${(e as Error).message}). Rien n'a été enregistré.`);
  }
}

/**
 * Envoie les notifications d'un événement déjà enregistré. Une erreur imprévue (stockage verrouillé…)
 * est signalée sans faire échouer la commande : ce qu'elle a enregistré l'est.
 */
async function tell(ctx: Ctx, send: () => Promise<DeliveryReport[]>): Promise<DeliveryReport[]> {
  try {
    return await send();
  } catch (e) {
    ctx.io.err(`lr : attention, notifications non envoyées : ${(e as Error).message}\n`);
    return [];
  }
}

/** Contact : --notify, sinon LR_NOTIFY. */
const notifyOf = (ctx: Ctx, value: string | undefined, role: "owner" | "reviewer") => parseNotify(value ?? ctx.io.env.LR_NOTIFY, role);

function warn(ctx: Ctx, warnings: { path: string; message: string }[]) {
  for (const w of warnings) ctx.io.err(`lr : attention, ${w.path} : ${w.message}\n`);
}

/** État en deux lignes : prête ou pourquoi pas, arbitrage humain. */
function stateLines(s: ReviewSummary): string {
  return `Prête pour la PR : ${s.readyForPr ? "oui" : `non (${s.notReady})`}\n` + (s.needsHuman ? `Arbitrage humain nécessaire : ${s.needsHuman}\n` : "");
}

function nextLines(next: { text: string; command: string | null }): string {
  return `\nProchaine étape : ${next.text}${next.command ? `\n  ${next.command}` : ""}\n`;
}

/** Dossier des skills livrés avec lr : à la racine du paquet (dist/lr.js comme src/cli/main.ts). */
function skillsSource(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(dir, "skills", "loopreview-owner", "SKILL.md"))) return join(dir, "skills");
    dir = dirname(dir);
  }
  throw new ReviewError("Skills introuvables à côté de lr (dossier skills/ du paquet).");
}

export const SKILLS = ["loopreview-owner", "loopreview-reviewer"];

/* ---------- commandes ---------- */

const COMMANDS: Record<string, Handler> = {
  async serve(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS.serve);
    noPositionals(positionals, "lr serve [--port 4747] [--no-open]");
    const io = ctx.io;
    if (!io.serve) throw new Error("Serveur indisponible.");
    const port = values.port ? Number(values.port) : 4747;
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError(`Port invalide : ${values.port}`);
    // Seul lr serve vérifie les mises à jour : les commandes des agents n'en parlent jamais.
    const updates = updateCheckDisabled(io.env)
      ? null
      : new UpdateWatcher({ env: io.env, current: VERSION, now: io.now, announce: (u) => io.out(`Version ${u.latest} disponible : lr self-update\n`) });
    try {
      // Dans l'interface, c'est toujours un humain qui agit, avec l'identité user.name de git.
      await io.serve({ projects: ctx.projects, me: undefined, port, open: !values["no-open"], project: registerCwd(ctx), updates });
    } finally {
      updates?.stop();
    }
  },

  async publish(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS.publish);
    noPositionals(positionals, "lr publish --key K --file p.json, ou lr publish --file p.json --notify <contact> pour créer la revue");
    if (!values.file) throw new UsageError("--file est requis : le fichier JSON à publier (« - » pour l'entrée standard).");
    if (values.key === undefined) {
      if (values.branch !== undefined) throw new UsageError("--branch s'utilise avec --key : il rattache une revue existante à la branche courante.");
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
        `Revue #${r.id} créée : ${r.head} → ${r.base}${res.baseDefaulted ? " (base : branche par défaut du dépôt)" : ""} · « ${r.title} » · uid ${r.uid}\n` +
          `Publication 1/${r.maxRounds} : révision ${rev.n} (${short(rev.head)}), manifeste version ${m.n} (revue ${m.data.review}).\n\n` +
          `Votre clé d'owner. Gardez-la : toutes vos commandes suivantes la prennent (--key), et personne d'autre ne doit l'utiliser.\n` +
          `  ${res.key}\n\n` +
          `Prochaine étape : lancez un ou plusieurs reviewers (des subagents), chacun avec :\n` +
          `  lr start-reviewing ${r.uid} --notify owner      (subagent éphémère : vous le relancerez avec lr resume)\n` +
          `  lr start-reviewing ${r.uid} --notify <contact>  (agent joignable : url:… ou cmd:…)\n`,
      );
      return;
    }
    if (values.notify !== undefined) throw new UsageError("--notify ne sert qu'à créer la revue ; pour changer de contact : lr resume --key K --notify <contact>.");
    if (values.name !== undefined) throw new UsageError("--name ne sert qu'à créer la revue (lr publish sans --key) ou à la rejoindre (lr start-reviewing).");
    const ref = ctx.agents.key(values.key);
    const { data, baseDir } = readPayload(ctx, values.file);
    const res = ctx.agents.publish(ref, data, baseDir, { branch: values.branch });
    if (res.role === "owner") warn(ctx, res.warnings);
    // Après l'enregistrement : publication de l'owner → reviewers actifs ; revue d'un reviewer → owner.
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
    if (positionals.length !== 1) throw new UsageError("Attendu : lr start-reviewing <id> --notify <contact> [--name n] (<id> : numéro, uid ou préfixe d'uid).");
    const id = positionals[0]!;
    if (!/^#?\d+$/.test(id) && !/^[a-z2-7]{4,10}$/i.test(id)) throw new UsageError(`Revue invalide : ${id} (attendu : un numéro, un uid ou un préfixe d'uid d'au moins 4 caractères).`);
    const notify = notifyOf(ctx, values.notify, "reviewer");
    const ref = ctx.agents.startReviewing(id, notify, values.name);
    const context = buildContext(ctx.reviews, ref);
    if (values.json) return json(ctx, context.data);
    ctx.io.out(
      `Vous relisez la revue #${ref.review.id} en tant que « ${ref.participant.name} ».\n` +
        `Votre clé de reviewer. Gardez-la : toutes vos commandes suivantes la prennent (--key).\n  ${ref.key}\n\n` +
        context.markdown,
    );
  },

  resume(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS.resume);
    noPositionals(positionals, "lr resume --key K [--notify <contact>]");
    // Seul un --notify explicite change le contact : LR_NOTIFY, hérité d'une autre session, ne le remplace pas en silence.
    const key = ctx.agents.key(values.key);
    const notify = values.notify === undefined ? undefined : parseNotify(values.notify, key.participant.role);
    const ref = ctx.agents.resume(key.key, notify);
    const context = buildContext(ctx.reviews, ref);
    if (values.json) return json(ctx, context.data);
    if (notify) ctx.io.out(`Contact mis à jour : ${context.data.you.notify}\n\n`);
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
      `Vous ne relisez plus la revue #${ref.review.id} (« ${ref.participant.name} »). Votre clé n'accepte plus que lr resume.\n` +
        deliveryLines(notifications) +
        (s.needsHuman ? `Arbitrage humain nécessaire : ${s.needsHuman}\n` : ""),
    );
  },

  close(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS.close);
    noPositionals(positionals, "lr close --key K [--undo]");
    const r = ctx.agents.close(ctx.agents.key(values.key), !!values.undo);
    if (values.json) return json(ctx, ctx.reviews.summary(r));
    ctx.io.out(`Revue #${r.id} ${values.undo ? "rouverte" : "fermée"}.\n`);
  },

  "create-pr"(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS["create-pr"]);
    noPositionals(positionals, "lr create-pr --key K [--dry-run]");
    const ref = ctx.agents.key(values.key);
    if (ref.participant.role !== "owner") throw new ReviewError("create-pr est réservé à l'owner.", 403);
    const r = ref.review;
    if (values["dry-run"]) {
      const plan = planPr(ctx.reviews, r);
      if (values.json) return json(ctx, { command: ["gh", ...plan.args, "--body-file", "<corps>"], body: plan.body, branchPushed: plan.notPushed === null });
      ctx.io.out(`${plan.command}\n\n${plan.body}\n` + (plan.notPushed ? `\nAvant de la créer : ${plan.notPushed}\n` : ""));
      return;
    }
    // La PR existe : un échec du partage de la revue est signalé, pas annulé.
    const { url, share } = createPr(ctx.reviews, r);
    if ("error" in share) ctx.io.err(`lr : attention, PR créée mais revue non poussée : ${share.error} (relancez lr sync)\n`);
    if (values.json) return json(ctx, { url, share });
    ctx.io.out(`Pull request créée : ${url}\n` + ("remote" in share ? (share.remote ? `Revue poussée vers ${share.remote}.\n` : "Revue enregistrée localement (aucun remote origin).\n") : ""));
  },

  async sync(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS.sync);
    noPositionals(positionals, "lr sync [--remote origin]");
    const before = ctx.notifier.marks();
    const report = new Share(ctx.reviews).sync({ remote: values.remote });
    // Les participants de cette machine apprennent ce qui est arrivé d'ailleurs (publication, revue, arrêt).
    const notifications = await tell(ctx, () => ctx.notifier.afterImport(before));
    const errors = [...(report.pulled?.errors ?? []).map((e) => `${e.uid} ignorée : ${e.message}`), ...report.pushed.errors.map((e) => `#${e.id} non poussée : ${e.message}`)];
    if (values.json) json(ctx, { ...report, notifications });
    else {
      printSync(ctx, report);
      ctx.io.out(deliveryLines(notifications));
    }
    for (const e of errors) ctx.io.err(`lr : ${e}\n`);
    return errors.length ? 1 : 0;
  },

  "install-skills"(args, ctx) {
    const { values, positionals } = parse(args, COMMAND_OPTIONS["install-skills"]);
    noPositionals(positionals, "lr install-skills [--for claude|codex] [--dir d]");
    if (values.for !== undefined && values.dir !== undefined) throw new UsageError("--for et --dir s'excluent.");
    if (values.for !== undefined && values.for !== "claude" && values.for !== "codex") throw new UsageError(`--for attend claude ou codex (reçu : ${values.for}).`);
    const home = ctx.io.home ?? homedir();
    let targets: string[];
    if (values.dir !== undefined) targets = [resolve(ctx.io.cwd, values.dir)];
    else if (values.for) targets = [join(home, `.${values.for}`, "skills")];
    else {
      targets = [".claude", ".codex"].filter((d) => existsSync(join(home, d))).map((d) => join(home, d, "skills"));
      if (!targets.length) throw new UsageError(`Ni ${join(home, ".claude")} ni ${join(home, ".codex")} n'existe : précisez --for claude|codex ou --dir <dossier>.`);
    }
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
    rememberSkillTargets(ctx, targets);
    if (values.json) return json(ctx, { written });
    ctx.io.out(`Skills installés :\n${written.map((w) => `  ${w}\n`).join("")}`);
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
    if (!root) throw new ReviewError("Installation de LoopReview introuvable (aucun package.json à côté de lr).");
    const mode = installMode(root, exec, io.env);
    if (mode.kind === "dev") {
      throw new ReviewError(
        `${mode.root} est une installation de développement (clone git ou npm link) : lr self-update ne met à jour que l'installation npm globale.\n` +
          `Pour mettre à jour ce dossier :\n  cd ${mode.root}\n  git pull\n  npm install\n  npm run build\npuis lr install-skills pour réinstaller les skills.`,
      );
    }
    if (mode.kind === "local") {
      throw new ReviewError(
        `lr tourne depuis ${mode.root}, pas depuis l'installation globale de npm (${mode.npmRoot}) : npm install -g ne le mettrait pas à jour.\n` +
          `Installez LoopReview en global (npm install -g ${PACKAGE}), ou mettez à jour le projet qui le contient.`,
      );
    }
    const before = VERSION;
    // La version vient de npm lui-même : même registre, proxy et authentification que l'installation.
    let latest: string | null = null;
    try {
      latest = npmLatest(exec, io.env);
      writeCache(io.env, { checkedAt: new Date((io.now ?? Date.now)()).toISOString(), latest });
    } catch (e) {
      if (!values.force) throw new ReviewError(`Dernière version inconnue (${(e as Error).message}) : vérifiez la configuration de npm (registre, proxy), ou relancez avec --force.`);
    }
    if (latest && !values.force && !isNewer(latest, before)) {
      if (values.json) return json(ctx, { updated: false, before, latest, after: before, skills: [] });
      io.out(`LoopReview est à jour (version ${before}).\n`);
      return;
    }
    say(`Mise à jour de LoopReview ${before} → ${latest ?? "latest"} : npm install -g ${PACKAGE}@latest\n`);
    const res = npm(exec, ["install", "-g", `${PACKAGE}@latest`], io.env);
    if (res.error || res.status !== 0) throw new ReviewError(`npm install -g ${PACKAGE}@latest a échoué : ${npmFailure(res)}`);
    // Le nouveau binaire, lancé à part : le code en mémoire est celui de l'ancienne version.
    const bin = installedBin(mode.npmRoot);
    const v = exec(process.execPath, [bin, "--version"], { env: io.env });
    const after = v.status === 0 && !v.error && parseVersion(v.stdout.trim()) ? v.stdout.trim() : null;
    // npm a réussi, mais la version installée n'est pas celle annoncée : ne pas crier victoire.
    if (latest && isNewer(latest, before) && (!after || !isNewer(after, before))) {
      throw new ReviewError(
        `npm install -g ${PACKAGE}@latest a réussi, mais ${bin} ${after ? `est toujours en version ${after}` : "ne donne pas sa version"} (npm annonçait ${latest}).\n` +
          `Causes possibles : un registre ou un miroir en retard (npm config get registry), des droits insuffisants sur ${mode.npmRoot} ` +
          `(terminal administrateur ou sudo), ou une installation de Node différente de celle du PATH. Rien d'autre n'a été changé.`,
      );
    }
    say(after === before ? `LoopReview réinstallé (version ${before})\n` : `LoopReview ${before} → ${after ?? "version inconnue"}\n`);
    // Une cible dont le dossier parent a disparu (~/.codex supprimé…) n'est pas recréée.
    const known = skillTargets(io.env);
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
      if (skills.length) io.out(`Skills réinstallés :\n${skills.map((s) => `  ${s.dir}${s.ok ? "" : ` : échec (${s.error})`}\n`).join("")}`);
      else if (!gone.length) io.out("Aucun skill à réinstaller (lr install-skills pour les installer).\n");
      if (gone.length) io.out(`Cibles ignorées et retirées de skills.json (dossier parent disparu) :\n${gone.map((d) => `  ${d}\n`).join("")}`);
    }
    return skills.every((s) => s.ok) ? 0 : 1;
  },
};

/** Cibles des skills déjà installés (~/.loopreview/skills.json). */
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

/** Cibles des skills installés, pour que lr self-update les réinstalle. */
function rememberSkillTargets(ctx: Ctx, targets: string[]) {
  saveSkillTargets(ctx.io.env, [...new Set([...skillTargets(ctx.io.env), ...targets])]);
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
    res.manifest ? `manifeste version ${res.manifest.n} (revue ${res.manifest.data.review})` : "",
    res.replies ? plural(res.replies, "réponse") : "",
    res.linked ? `revue rattachée à ${res.linked}` : "",
  ].filter(Boolean);
  return `Publication ${s.round}/${s.maxRounds} enregistrée : révision ${rev.n} (${short(rev.head)})${parts.length ? ", " + parts.join(", ") : ""}.\n`;
}

function reviewerJson(res: ReviewerPublishResult) {
  return { role: "reviewer", review: res.review.id, round: res.round, threads: res.threads.map((t) => `T${t.id}`), replies: res.replies };
}

function reviewerText(res: ReviewerPublishResult): string {
  const t = res.threads;
  return (
    `Revue envoyée : ${VERDICT_LABEL[res.round.verdict].toLowerCase()} sur la révision ${res.round.revision}, ` +
    `${plural(t.length, "fil")}${t.length ? ` (${t.map((x) => `T${x.id}`).join(", ")})` : ""}, ${plural(res.replies, "réponse")}.\n`
  );
}

function printSync(ctx: Ctx, report: SyncReport) {
  const ids = (l: { id: number }[]) => (l.length ? ` (${l.map((x) => `#${x.id}`).join(", ")})` : "");
  if (!report.remote) ctx.io.out("Aucun remote origin : snapshots enregistrés localement seulement (--remote <nom> pour en choisir un).\n");
  if (report.pulled) {
    const p = report.pulled;
    ctx.io.out(
      `Récupéré de ${p.remote} : ${plural(p.imported.length, "revue importée", "revues importées")}${ids(p.imported)}, ` +
        `${plural(p.updated.length, "mise à jour", "mises à jour")}${ids(p.updated)}, ${plural(p.unchanged, "inchangée", "inchangées")}.\n`,
    );
  }
  for (const x of report.pushed.results) {
    const what = [
      x.merged ? `fusionnée avec ${report.remote}` : "",
      x.pushed ? `poussée vers ${report.remote}` : report.remote ? "déjà à jour sur " + report.remote : x.written ? "snapshot enregistré" : "snapshot inchangé",
    ].filter(Boolean);
    ctx.io.out(`#${x.id} (${x.uid}) : ${what.join(", ")} · refs/loopreview/${x.uid} = ${short(x.commit)}\n`);
  }
}

