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

export const DELIVERY_WAIT_MS = 10_000;

export interface DeliveryOptions {
  waitMs?: number;
}

export type NotifyEvent = "publication" | "review" | "stopped" | "unreachable" | "approved" | "relaunched" | "closed" | "reopened";

export interface Notification {
  event: NotifyEvent;
  review: { id: number; uid: Uid; title: string };
  recipient: { pid: Uid; role: ParticipantRole; name: string };
  message: string;
  context: string;
  relay?: { via: "owner"; reviewers: { pid: Uid; name: string; key: string; command: string; mission: string | null }[] };
}

export type DeliveryResult = { ok: true } | { ok: false; error: string };

export type DirectNotify = Exclude<Notify, { kind: "owner" }>;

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
      rs.on("error", () => {});
      rs.destroy();
      rq.destroy();
    });
    rq.on("error", (e: NodeJS.ErrnoException) => finish({ ok: false, error: e.code ? `${e.code} (${u.host})` : e.message }));
    rq.end(data);
  });
}

const seconds = (ms: number) => (ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`);

export function expandCommand(
  command: string,
  values: { message: string; file: string | null },
  platform: NodeJS.Platform = process.platform,
): { command: string; env: Record<string, string> } {
  const win = platform === "win32";
  const message = win ? values.message.replace(/"/g, "'").replace(/(\\+)$/, "$1$1") : values.message;
  const env: Record<string, string> = { LR_MESSAGE: message, LR_FILE: values.file ?? "" };
  const quoted = (name: "message" | "file") => {
    const v = name === "message" ? "LR_MESSAGE" : "LR_FILE";
    return win ? `"%${v}%"` : `"$${v}"`;
  };
  const refused = commandProblem(command, platform);
  if (refused) throw new Error(refused);
  const text = win ? command.replace(/%/g, "%%") : command;
  const out = text.replace(MARKER, (_m, before: string, name: "message" | "file") => before + quoted(name));
  return { command: out, env };
}

function deliveryDir(): string {
  sweepNotificationFiles();
  return mkdtempSync(join(tmpdir(), "lr-notify-"));
}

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
      child.unref();
      finish({ ok: true });
    }, waitMs);
    child.once("error", (e) => finish({ ok: false, error: `the command does not start: ${e.message}` }));
    child.once("exit", (code, signal) =>
      finish(code === 0 ? { ok: true } : { ok: false, error: signal ? `the command was stopped (${signal})` : `the command exited with code ${code}` }),
    );
  });
}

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

export async function deliver(notify: DirectNotify, n: Notification, opts: DeliveryOptions = {}): Promise<DeliveryResult> {
  const waitMs = opts.waitMs ?? DELIVERY_WAIT_MS;
  if (notify.kind === "url") return postJson(notify.url, n, waitMs);
  const refused = commandProblem(notify.command);
  if (refused) return { ok: false, error: refused };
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

export type ReviewEvent =
  | { event: "publication"; round: Round }
  | { event: "review"; round: Round }
  | { event: "stopped"; pid: Uid }
  | { event: "unreachable"; pid: Uid; error?: string }
  | { event: "approved"; round: Round }
  | { event: "relaunched"; by?: string; at: string }
  | { event: "closed" | "reopened"; by: string };

export function roundEvent(r: Review, round: Round): ReviewEvent | null {
  const owner = ownerOf(r);
  if (round.role === "author") return owner && round.author.pid === owner.pid ? { event: "publication", round } : null;
  return !round.author.pid && round.verdict === "approve" ? { event: "approved", round } : { event: "review", round };
}

export interface DeliveryReport {
  event: NotifyEvent;
  recipient: Notification["recipient"];
  via: string | null;
  status: "sent" | "failed" | "remote";
  error: string | null;
  stopped?: true;
}

export type Marks = Map<Uid, { rounds: Set<Uid>; stopped: Set<Uid>; relaunchedAt: string | null }>;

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

  private localKeys(r: Review): Map<Uid, { key: string; local: LocalKey }> {
    const out = new Map<Uid, { key: string; local: LocalKey }>();
    for (const [key, local] of Object.entries(this.store.readLocal().keys)) if (local.review === r.uid) out.set(local.pid, { key, local });
    return out;
  }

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

  private context(r: Review, p: Participant, key: string, local: LocalKey): string {
    try {
      return buildContext(this.reviews, { key, review: r, participant: p, local } satisfies KeyRef).markdown;
    } catch (e) {
      return `Context unavailable here (${(e as Error).message}): run lr resume --key ${key}.`;
    }
  }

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
      if (!res.ok && p.role === "reviewer" && e.event === "publication" && this.markUnreachable(r.id, p.pid)) {
        unreachable.push({ pid: p.pid, error: res.error });
        return { ...report, stopped: true };
      }
      return report;
    };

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
      this.record(theirs.key, res);
      for (const x of reviewers) this.record(x.key, res);
      const via = `owner (${notifyLabel(theirs.local.notify)})`;
      return relayed.map((p) => ({ event: e.event, recipient: who(p), via, status: res.ok ? "sent" : "failed", error: res.ok ? null : res.error }));
    };

    const reports = (await Promise.all([...targets.filter((p) => !relayed.includes(p)).map(async (p) => [await direct(p)]), relay()])).flat();
    for (const x of unreachable) reports.push(...(await this.send(r.id, { event: "unreachable", ...x })));
    return reports;
  }

  private review(id: number): Review {
    try {
      return this.reviews.get(id);
    } catch {
      return this.store.require(id);
    }
  }

  private markUnreachable(reviewId: number, pid: Uid): boolean {
    return this.store.update(reviewId, (r) => {
      const p = r.participants.find((x) => x.pid === pid);
      if (!p || p.stopped) return false;
      p.stopped = { at: new Date().toISOString(), reason: "unreachable" };
      return true;
    });
  }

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
      if (r.state === "open" && r.relaunchedAt && r.relaunchedAt !== known?.relaunchedAt) events.push({ event: "relaunched", at: r.relaunchedAt });
      const last = pubs.at(-1);
      const sent = last && r.state === "open" && last.uid === lastPublication(r)?.uid ? last : null;
      if (sent) events.unshift({ event: "publication", round: sent });
      const skipped = pubs.filter((x) => x !== sent).map((x) => x.uid);
      if (skipped.length) {
        this.store.updateLocal((d) => {
          for (const { key } of keys.values()) {
            const k = d.keys[key];
            if (k) k.notified = [...new Set([...(k.notified ?? []), ...skipped])];
          }
        });
      }
      const id = r.id;
      jobs.push(
        events.reduce<Promise<DeliveryReport[]>>(async (acc, e) => [...(await acc), ...(await this.send(id, e))], Promise.resolve([])),
      );
    }
    return (await Promise.all(jobs)).flat().filter((x) => x.status !== "remote");
  }
}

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
