import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { displayName, lastPublication, onLastPublication, ownerOf, publications, reviewersOf } from "./approval.ts";
import { buildContext } from "./context.ts";
import { VERDICT_LABEL } from "./feedback.ts";
import { commandProblem, MARKER, notifyLabel, type KeyRef } from "./keys.ts";
import type { LocalKey, Notify, Participant, ParticipantRole, Review, Round, Uid } from "./model.ts";
import type { Reviews } from "./reviews.ts";

/**
 * Sending notifications: a JSON POST (`url:`), a command run by the platform's shell (`cmd:`), or
 * a relay to the owner for an ephemeral reviewer (`owner`). Contacts live in local.json: only the
 * participants whose key is on this machine are notified from here; the others are notified by
 * `lr sync` on their own machine.
 */

/** Delivery timeout: the response of a url, or the time after which a command still running has succeeded. */
export const DELIVERY_WAIT_MS = 10_000;

export interface DeliveryOptions {
  /** 10 s by default; tests shorten it. */
  waitMs?: number;
}

export type NotifyEvent = "publication" | "review" | "stopped" | "unreachable" | "approved" | "relaunched" | "closed" | "reopened";

/** What the recipient gets: the POST body, and the `{file}` file as Markdown. */
export interface Notification {
  event: NotifyEvent;
  review: { id: number; uid: Uid; title: string };
  recipient: { pid: Uid; role: ParticipantRole; name: string };
  /** One line, with the command to run. */
  message: string;
  /** The `lr resume` Markdown for this recipient. */
  context: string;
  /**
   * Reviewers on `--notify owner` (ephemeral subagents): the owner receives the event for them and
   * relaunches one subagent per reviewer with its key (`lr resume --key …`), and gives it its
   * `mission` (`--mission`, null: the whole branch).
   */
  relay?: { via: "owner"; reviewers: { pid: Uid; name: string; key: string; command: string; mission: string | null }[] };
}

export type DeliveryResult = { ok: true } | { ok: false; error: string };

/** A contact reached directly (the `owner` relay goes through the owner's contact). */
export type DirectNotify = Exclude<Notify, { kind: "owner" }>;

/* ---------- low-level delivery ---------- */

/** JSON POST: success on a 2xx response before the timeout. */
export function postJson(url: string, body: unknown, waitMs = DELIVERY_WAIT_MS): Promise<DeliveryResult> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: DeliveryResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return resolve({ ok: false, error: `invalid address: ${url}` });
    }
    const data = Buffer.from(JSON.stringify(body), "utf8");
    const lib = u.protocol === "https:" ? https : http;
    // No agent: no kept-alive connection holds the command after the send.
    const rq = lib.request(u, {
      method: "POST",
      agent: false,
      headers: { "content-type": "application/json; charset=utf-8", "content-length": data.length, "user-agent": "loopreview" },
    });
    const timer = setTimeout(() => {
      finish({ ok: false, error: `no response within ${seconds(waitMs)}` });
      rq.destroy();
    }, waitMs);
    rq.on("response", (rs) => {
      const code = rs.statusCode ?? 0;
      finish(code >= 200 && code < 300 ? { ok: true } : { ok: false, error: `HTTP response ${code}` });
      // The status code is enough: an endless body (stream, long polling) must not keep the socket, or lr, alive.
      rs.on("error", () => {});
      rs.destroy();
      rq.destroy();
    });
    rq.on("error", (e: NodeJS.ErrnoException) => finish({ ok: false, error: e.code ? `${e.code} (${u.host})` : e.message }));
    rq.end(data);
  });
}

const seconds = (ms: number) => (ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`);

/**
 * Replaces `{message}` and `{file}` in a command, quoted for the platform's shell. The values
 * always go through the environment (`LR_MESSAGE`, `LR_FILE`), never into the command.
 * - sh: `"$LR_MESSAGE"` and `"$LR_FILE"`. sh never parses the result of an expansion again: no
 *   context around the marker can execute the value.
 * - cmd.exe: `"%LR_MESSAGE%"`, the value going through the environment. cmd.exe does not
 *   reinterpret the text of an expanded variable, and inside quotes `& | < > ^` stay literal; so the
 *   value contains no double quote (replaced with single quotes), the only way to stop it from
 *   breaking out, including when the command is a .cmd file that passes on its arguments (`%*`).
 *   Trailing backslashes are doubled so the program does not read `\"`.
 *   The command is written to a .cmd file (see `runCommand`): its literal `%` are doubled (`%%`),
 *   to keep the meaning they had on the command line.
 * A command that `commandProblem` refuses (marker glued or quoted, `^` or unclosed quote on
 * Windows) throws an error.
 */
export function expandCommand(
  command: string,
  values: { message: string; file: string | null },
  platform: NodeJS.Platform = process.platform,
): { command: string; env: Record<string, string> } {
  const win = platform === "win32";
  const message = win ? values.message.replace(/"/g, "'").replace(/(\\+)$/, "$1$1") : values.message;
  // LR_FILE always set: a value inherited from the environment must not pass for ours.
  const env: Record<string, string> = { LR_MESSAGE: message, LR_FILE: values.file ?? "" };
  const quoted = (name: "message" | "file") => {
    const v = name === "message" ? "LR_MESSAGE" : "LR_FILE";
    return win ? `"%${v}%"` : `"$${v}"`;
  };
  const refused = commandProblem(command, platform);
  if (refused) throw new Error(refused);
  // Markers contain no %: doubling first does not touch lr's variables.
  const text = win ? command.replace(/%/g, "%%") : command;
  const out = text.replace(MARKER, (_m, before: string, name: "message" | "file") => before + quoted(name));
  return { command: out, env };
}

/** Private folder of one delivery ({file} file, .cmd launcher), removed after a day. */
function deliveryDir(): string {
  sweepNotificationFiles();
  return mkdtempSync(join(tmpdir(), "lr-notify-"));
}

/**
 * Runs the command through the shell without waiting for it to end: success if it is still running
 * after the timeout or exits with 0; failure if it exits earlier with another code or does not
 * start. The whole command runs to the end, even after lr exits:
 * - POSIX: `sh -c` in its own process group (`detached`).
 * - Windows: without `detached`, Node puts the child in a job killed when lr exits; with it, the
 *   child has no console and cmd.exe sometimes exits with 0xC000013A. So the command is written to a
 *   .cmd file run by a grandchild cmd.exe (`cmd.exe /d /c cmd.exe /d /c <file>`): the job lets it
 *   go, it keeps the console and finishes the command; the outer one passes on the exit code and
 *   may die with lr. It only reads the file path: it never expands `%LR_MESSAGE%`.
 */
export function runCommand(command: string, env: Record<string, string>, waitMs = DELIVERY_WAIT_MS, dir?: string): Promise<DeliveryResult> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      const full = { ...process.env, ...env };
      if (process.platform === "win32") {
        const run = join(dir ?? deliveryDir(), "run.cmd");
        writeFileSync(run, `@echo off\r\n${command}\r\n`);
        child = spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", "cmd.exe", "/d", "/c", run], { env: full, stdio: "ignore", windowsHide: true });
      } else {
        child = spawn(command, { shell: true, env: full, stdio: "ignore", detached: true });
      }
    } catch (e) {
      return resolve({ ok: false, error: `the command does not start: ${(e as Error).message}` });
    }
    let done = false;
    const finish = (r: DeliveryResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      // Still running: that is a success, and it carries on without holding lr.
      child.unref();
      finish({ ok: true });
    }, waitMs);
    child.once("error", (e) => finish({ ok: false, error: `the command does not start: ${e.message}` }));
    child.once("exit", (code, signal) =>
      finish(code === 0 ? { ok: true } : { ok: false, error: signal ? `the command was stopped (${signal})` : `the command exited with code ${code}` }),
    );
  });
}

/** Markdown of the whole notification (`{file}`). */
export function notificationMarkdown(n: Notification): string {
  const o = [
    `# LoopReview: notification (${n.event})`,
    "",
    `- Review: #${n.review.id} "${n.review.title}" · uid ${n.review.uid}`,
    `- Recipient: ${n.recipient.role} "${n.recipient.name}" (pid ${n.recipient.pid})`,
  ];
  for (const x of n.relay?.reviewers ?? []) {
    o.push(`- Relay: "${x.name}" is an ephemeral subagent (--notify owner): relaunch a subagent with \`${x.command}\``);
    o.push(`  Its mission (give it to the subagent word for word): ${x.mission ? oneLine(x.mission) : "none, it reviews the whole branch"}`);
  }
  o.push("", n.message, "", "---", "", n.context);
  return o.join("\n");
}

/** Sends a notification through a direct contact (url or cmd). */
export async function deliver(notify: DirectNotify, n: Notification, opts: DeliveryOptions = {}): Promise<DeliveryResult> {
  const waitMs = opts.waitMs ?? DELIVERY_WAIT_MS;
  if (notify.kind === "url") return postJson(notify.url, n, waitMs);
  // Contact saved before this check existed: refused at delivery rather than run unprotected.
  const refused = commandProblem(notify.command);
  if (refused) return { ok: false, error: refused };
  // Files left in place: the command may read them after we return (removed after a day).
  const wantsFile = notify.command.includes("{file}");
  const dir = wantsFile || process.platform === "win32" ? deliveryDir() : undefined;
  let file: string | null = null;
  if (wantsFile) {
    file = join(dir!, "notification.md");
    writeFileSync(file, notificationMarkdown(n));
  }
  const { command, env } = expandCommand(notify.command, { message: n.message, file });
  return runCommand(command, env, waitMs, dir);
}

/** Removes {file} files older than a day: their command had plenty of time to read them. */
function sweepNotificationFiles() {
  try {
    const dir = tmpdir();
    for (const name of readdirSync(dir)) {
      if (!name.startsWith("lr-notify-")) continue;
      const path = join(dir, name);
      try {
        if (Date.now() - statSync(path).mtimeMs > 86_400_000) rmSync(path, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
}

/* ---------- events ---------- */

/** A review event, and what is needed to describe it. */
export type ReviewEvent =
  | { event: "publication"; round: Round }
  | { event: "review"; round: Round }
  | { event: "stopped"; pid: Uid }
  /** `error`: the reason for the failure, when it happened here. */
  | { event: "unreachable"; pid: Uid; error?: string }
  | { event: "approved"; round: Round }
  /** `at`: the date of the relaunch (`relaunchedAt`), which identifies the event; `by` is absent when it comes from another machine. */
  | { event: "relaunched"; by?: string; at: string }
  | { event: "closed" | "reopened"; by: string };

/**
 * The event of a round: the owner's publication, a human's approval, or a reviewer's round. Null for
 * a round by the creator of a review with no owner (created from the web UI): nobody to notify.
 */
export function roundEvent(r: Review, round: Round): ReviewEvent | null {
  const owner = ownerOf(r);
  if (round.role === "author") return owner && round.author.pid === owner.pid ? { event: "publication", round } : null;
  return !round.author.pid && round.verdict === "approve" ? { event: "approved", round } : { event: "review", round };
}

/** Result of a delivery, for display. */
export interface DeliveryReport {
  event: NotifyEvent;
  recipient: Notification["recipient"];
  /** Contact used (`owner (url:…)` for a relay), null if none here. */
  via: string | null;
  /** `sent`; `failed`; `remote`: their key is not on this machine (they are notified by lr sync on theirs). */
  status: "sent" | "failed" | "remote";
  error: string | null;
  /** Unreachable reviewer: they stop reviewing, and the owner is notified (next report). */
  stopped?: true;
}

/** What the participants of each review had before an import: rounds, stops and latest relaunch. */
export type Marks = Map<Uid, { rounds: Set<Uid>; stopped: Set<Uid>; relaunchedAt: string | null }>;

/** Id of an event for `notified`: never the same one twice to the same recipient. */
function eventId(e: ReviewEvent): string | null {
  if (e.event === "publication" || e.event === "review" || e.event === "approved") return e.round.uid;
  if (e.event === "stopped" || e.event === "unreachable") return `stopped:${e.pid}`;
  if (e.event === "relaunched") return `relaunched:${e.at}`;
  return null;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export class Notifier {
  constructor(
    readonly reviews: Reviews,
    readonly opts: DeliveryOptions = {},
  ) {}

  private get store() {
    return this.reviews.store;
  }

  /** Local key of each participant of the review (pid → key). */
  private localKeys(r: Review): Map<Uid, { key: string; local: LocalKey }> {
    const out = new Map<Uid, { key: string; local: LocalKey }>();
    for (const [key, local] of Object.entries(this.store.readLocal().keys)) if (local.review === r.uid) out.set(local.pid, { key, local });
    return out;
  }

  /** Recipients of an event, without whoever caused it. */
  private recipients(r: Review, e: ReviewEvent): Participant[] {
    const owner = ownerOf(r);
    const active = reviewersOf(r).filter((p) => !p.stopped);
    switch (e.event) {
      case "publication":
        return active;
      case "closed":
        return [...(owner ? [owner] : []), ...active];
      case "review":
        return owner && e.round.author.pid !== owner.pid ? [owner] : [];
      default:
        return owner ? [owner] : [];
    }
  }

  /** The event's sentence, without the review header. */
  private what(r: Review, e: ReviewEvent): string {
    const pubs = publications(r);
    const nameOf = (pid: Uid) => r.participants.find((p) => p.pid === pid)?.name ?? pid;
    switch (e.event) {
      case "publication": {
        const n = pubs.findIndex((x) => x.uid === e.round.uid) + 1;
        return `${displayName(r, e.round.author)} published publication ${n} (${e.round.scope === "architecture" ? "architecture" : "code"} review), to review`;
      }
      case "review": {
        const who = e.round.author.pid ? displayName(r, e.round.author) : `${e.round.author.name} (human)`;
        const pub = e.round.publication ? pubs.findIndex((x) => x.uid === e.round.publication) + 1 : 0;
        return `${who} sent their round${pub ? ` on publication ${pub}` : ""}: ${VERDICT_LABEL[e.round.verdict].toLowerCase()}`;
      }
      case "stopped": {
        const approved = r.rounds.some((x) => x.author.pid === e.pid && x.verdict === "approve" && onLastPublication(r, x));
        return `${nameOf(e.pid)} stopped reviewing${approved ? "" : ", without approving the latest publication"}`;
      }
      case "unreachable":
        return `${nameOf(e.pid)} is unreachable${e.error ? ` (${e.error})` : ""} and no longer reviews`;
      case "approved":
        return `${e.round.author.name} (human) approved the review`;
      case "relaunched":
        return `${e.by ? `${e.by} (human)` : "The human (on another machine)"} relaunched the reviewers: the current reviewers no longer count, start new ones`;
      case "closed":
        return `${e.by} closed the review`;
      case "reopened":
        return `${e.by} reopened the review`;
    }
  }

  /** The `lr resume` context of a key's participant (or the error that prevents it). */
  private context(r: Review, p: Participant, key: string, local: LocalKey): string {
    try {
      return buildContext(this.reviews, { key, review: r, participant: p, local } satisfies KeyRef).markdown;
    } catch (e) {
      return `Context unavailable here (${(e as Error).message}): run lr resume --key ${key}.`;
    }
  }

  /**
   * Reserves an event for its recipients, under the lock and before any delivery: those who already
   * have it (sent, or being sent by another lr: two syncs at once) are left out, the others record it
   * right away. At most once, even if the delivery then fails. A recipient with no key here stays
   * (it will be shown as "another machine").
   */
  private reserve(wanted: Participant[], keys: Map<Uid, { key: string; local: LocalKey }>, id: string): Participant[] {
    return this.store.updateLocal((d) =>
      wanted.filter((p) => {
        const key = keys.get(p.pid)?.key;
        const k = key ? d.keys[key] : undefined;
        if (!k) return true;
        if ((k.notified ??= []).includes(id)) return false;
        k.notified.push(id);
        return true;
      }),
    );
  }

  /** Records the result of a delivery on a key. */
  private record(key: string, res: DeliveryResult) {
    const now = new Date().toISOString();
    this.store.updateLocal((d) => {
      const k = d.keys[key];
      if (!k) return;
      k.delivery ??= { lastOk: null, lastError: null };
      if (res.ok) {
        k.delivery.lastOk = now;
        k.delivery.lastError = null;
        delete k.delivery.lastErrorAt;
      } else {
        k.delivery.lastError = res.error;
        k.delivery.lastErrorAt = now;
      }
    });
  }

  /**
   * Sends an event to its recipients, in parallel, after saving. An unreachable reviewer moves to
   * `stopped.reason = "unreachable"` and the owner is notified; a failure towards the owner is
   * recorded in their key (the web UI shows it) and the next event retries.
   */
  async send(reviewId: number, e: ReviewEvent): Promise<DeliveryReport[]> {
    const r = this.review(reviewId);
    const keys = this.localKeys(r);
    const id = eventId(e);
    const owner = ownerOf(r);
    const wanted = this.recipients(r, e);
    const targets = id ? this.reserve(wanted, keys, id) : wanted;
    const ownerIsTarget = targets.some((p) => p.pid === owner?.pid);
    const head = `LoopReview #${r.id} "${oneLine(r.title)}"`;
    const what = this.what(r, e);

    const review = { id: r.id, uid: r.uid, title: r.title };
    const who = (p: Participant) => ({ pid: p.pid, role: p.role, name: p.name });
    const relayed = targets.filter((p) => keys.get(p.pid)?.local.notify.kind === "owner");
    const unreachable: { pid: Uid; error: string }[] = [];

    // Direct contact (url, cmd), or none here.
    const direct = async (p: Participant): Promise<DeliveryReport> => {
      const recipient = who(p);
      const mine = keys.get(p.pid);
      if (!mine) return { event: e.event, recipient, via: null, status: "remote", error: null };
      const n: Notification = {
        event: e.event,
        review,
        recipient,
        message: oneLine(`${head}: ${what}. Resume with: lr resume --key ${mine.key}`),
        context: this.context(r, p, mine.key, mine.local),
      };
      const res = await deliver(mine.local.notify as DirectNotify, n, this.opts);
      this.record(mine.key, res);
      const report: DeliveryReport = { event: e.event, recipient, via: notifyLabel(mine.local.notify), status: res.ok ? "sent" : "failed", error: res.ok ? null : res.error };
      // Unreachable reviewer on a publication to review: they stop reviewing, and the owner will be notified.
      // A failed closing notice is not a fault: only the failure is recorded.
      if (!res.ok && p.role === "reviewer" && e.event === "publication" && this.markUnreachable(r.id, p.pid)) {
        unreachable.push({ pid: p.pid, error: res.error });
        return { ...report, stopped: true };
      }
      return report;
    };

    /*
     * Reviewers on --notify owner: a single notification to the owner, with each one's key, so as not
     * to wake them several times at once. Not needed if the owner already receives the event.
     */
    const relay = async (): Promise<DeliveryReport[]> => {
      if (!relayed.length || ownerIsTarget || !owner) return [];
      const theirs = keys.get(owner.pid);
      if (!theirs) return relayed.map((p) => ({ event: e.event, recipient: who(p), via: "owner", status: "remote", error: null }));
      const reviewers = relayed.map((p) => {
        const key = keys.get(p.pid)!.key;
        return { pid: p.pid, name: p.name, key, command: `lr resume --key ${key}`, mission: p.mission ?? null };
      });
      const list = reviewers.map((x) => `"${x.name}": ${x.command}${x.mission ? ` (mission: ${x.mission})` : ""}`).join("; ");
      const n: Notification = {
        event: e.event,
        review,
        recipient: who(owner),
        message: oneLine(
          `${head}: ${what}. For ${reviewers.length > 1 ? "your reviewers" : "your reviewer"} on --notify owner, relaunch one subagent per reviewer with its key${reviewers.some((x) => x.mission) ? " and give it its mission" : ""}: ${list}`,
        ),
        context: this.context(r, owner, theirs.key, theirs.local),
        relay: { via: "owner", reviewers },
      };
      const res = await deliver(theirs.local.notify as DirectNotify, n, this.opts);
      // A failed relay means an unreachable owner: the reviewers are not at fault.
      this.record(theirs.key, res);
      for (const x of reviewers) this.record(x.key, res);
      const via = `owner (${notifyLabel(theirs.local.notify)})`;
      return relayed.map((p) => ({ event: e.event, recipient: who(p), via, status: res.ok ? "sent" : "failed", error: res.ok ? null : res.error }));
    };

    const reports = (await Promise.all([...targets.filter((p) => !relayed.includes(p)).map(async (p) => [await direct(p)]), relay()])).flat();
    // The owner learns about each unreachable reviewer, one after the other.
    for (const x of unreachable) reports.push(...(await this.send(r.id, { event: "unreachable", ...x })));
    return reports;
  }

  /** The review up to date with its branch; as saved if its commits are missing here (imported review). */
  private review(id: number): Review {
    try {
      return this.reviews.get(id);
    } catch {
      return this.store.require(id);
    }
  }

  /** Stops an unreachable reviewer (an earlier stop stays). True if they were still reviewing. */
  private markUnreachable(reviewId: number, pid: Uid): boolean {
    return this.store.update(reviewId, (r) => {
      const p = r.participants.find((x) => x.pid === pid);
      if (!p || p.stopped) return false;
      p.stopped = { at: new Date().toISOString(), reason: "unreachable" };
      return true;
    });
  }

  /* ---------- lr sync ---------- */

  /** Rounds and stops known for each review, before an import. */
  marks(): Marks {
    const m: Marks = new Map();
    for (const r of this.store.list()) {
      m.set(r.uid, {
        rounds: new Set(r.rounds.map((x) => x.uid)),
        stopped: new Set(r.participants.filter((p) => p.stopped).map((p) => p.pid)),
        relaunchedAt: r.relaunchedAt ?? null,
      });
    }
    return m;
  }

  /**
   * After an import: notifies local participants of the imported events (owner's publication,
   * reviewer's round, a reviewer stopping) they have not received yet. Several publications imported
   * at once give a single notification, the latest; the others are recorded as received.
   */
  async afterImport(before: Marks): Promise<DeliveryReport[]> {
    const jobs: Promise<DeliveryReport[]>[] = [];
    for (const r of this.store.list()) {
      const keys = this.localKeys(r);
      if (!keys.size) continue;
      const known = before.get(r.uid);
      const fresh = r.rounds.filter((x) => !known?.rounds.has(x.uid));
      const owner = ownerOf(r);
      const pubs = fresh.filter((x) => x.role === "author" && owner && x.author.pid === owner.pid);
      const events: ReviewEvent[] = [
        ...fresh.filter((x) => x.role === "reviewer").map((round) => roundEvent(r, round)!),
        ...r.participants
          .filter((p) => p.stopped && p.stopped.reason !== "relaunched" && !known?.stopped.has(p.pid))
          .map((p): ReviewEvent => (p.stopped!.reason === "unreachable" ? { event: "unreachable", pid: p.pid } : { event: "stopped", pid: p.pid })),
      ];
      // Imported relaunch: the owner here starts new reviewers (only once per relaunch, via `notified`).
      if (r.state === "open" && r.relaunchedAt && r.relaunchedAt !== known?.relaunchedAt) events.push({ event: "relaunched", at: r.relaunchedAt });
      const last = pubs.at(-1);
      const sent = last && r.state === "open" && last.uid === lastPublication(r)?.uid ? last : null;
      if (sent) events.unshift({ event: "publication", round: sent });
      // Older publications are superseded: recorded as received, not sent.
      const skipped = pubs.filter((x) => x !== sent).map((x) => x.uid);
      if (skipped.length) {
        this.store.updateLocal((d) => {
          for (const { key } of keys.values()) {
            const k = d.keys[key];
            if (k) k.notified = [...new Set([...(k.notified ?? []), ...skipped])];
          }
        });
      }
      // Events of one review go out one after the other: the same agent is not woken twice at once.
      const id = r.id;
      jobs.push(
        events.reduce<Promise<DeliveryReport[]>>(async (acc, e) => [...(await acc), ...(await this.send(id, e))], Promise.resolve([])),
      );
    }
    // Participants elsewhere are notified on their own machine.
    return (await Promise.all(jobs)).flat().filter((x) => x.status !== "remote");
  }
}

/** One line per delivery, for command output. */
export function deliveryLines(reports: DeliveryReport[]): string {
  if (!reports.length) return "";
  const label: Record<NotifyEvent, string> = {
    publication: "publication",
    review: "round",
    stopped: "stop",
    unreachable: "unreachable reviewer",
    approved: "approval",
    relaunched: "reviewers relaunched",
    closed: "closing",
    reopened: "reopening",
  };
  const lines = reports.map((x) => {
    const who = `${x.recipient.role} "${x.recipient.name}"`;
    const what =
      x.status === "sent"
        ? `notified (${x.via})`
        : x.status === "remote"
          ? "their key is on another machine: they will be notified by lr sync there"
          : `failed (${x.via}): ${x.error}` +
            (x.stopped ? `; ${x.recipient.name} is unreachable and no longer reviews` : x.recipient.role === "owner" || x.via?.startsWith("owner") ? "; the next event will retry" : "");
    return `  ${label[x.event]} → ${who}: ${what}\n`;
  });
  return `Notifications:\n${lines.join("")}`;
}
