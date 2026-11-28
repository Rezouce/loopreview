import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedToReview, displayName, onLastPublication, ownerOf, publications, reviewerInfos, reviewersOf, voidedApproval } from "./approval.ts";
import { VERDICT_LABEL } from "./feedback.ts";
import { commandProblem, MARKER } from "./keys.ts";
import type { LocalKey, Notify, Participant, ParticipantRole, Review, Round, Uid } from "./model.ts";

export const DELIVERY_WAIT_MS = 10_000;

export interface DeliveryOptions {
  waitMs?: number;
}

export type NotifyEvent = "publication" | "review" | "stopped" | "unreachable" | "approved" | "relaunched" | "rounds" | "closed" | "reopened";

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

export type Delivery = (notify: DirectNotify, n: Notification) => Promise<DeliveryResult>;

export const hooks =
  (opts: DeliveryOptions = {}): Delivery =>
  (notify, n) =>
    deliver(notify, n, opts);

export type ReviewEvent =
  | { event: "publication"; round: Round }
  | { event: "review"; round: Round }
  | { event: "stopped"; pid: Uid }
  | { event: "unreachable"; pid: Uid; error?: string }
  | { event: "approved"; round: Round }
  | { event: "relaunched"; by?: string; at: string }
  | { event: "rounds"; by?: string; maxRounds: number; reviewers: Uid[]; removed: Uid[] }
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

export function eventId(e: ReviewEvent): string | null {
  if (e.event === "publication" || e.event === "review" || e.event === "approved") return e.round.uid;
  if (e.event === "stopped" || e.event === "unreachable") return `stopped:${e.pid}`;
  if (e.event === "relaunched") return `relaunched:${e.at}`;
  return null;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export type LocalKeys = Map<Uid, { key: string; local: LocalKey }>;

export function recipients(r: Review, e: ReviewEvent): Participant[] {
  const owner = ownerOf(r);
  const active = reviewersOf(r).filter((p) => !p.stopped);
  switch (e.event) {
    case "publication": {
      const asked = new Set(reviewerInfos(r).filter((x) => askedToReview(x, r.maxRounds)).map((x) => x.pid));
      return active.filter((p) => asked.has(p.pid));
    }
    case "closed":
      return [...(owner ? [owner] : []), ...active];
    case "review":
      return owner && e.round.author.pid !== owner.pid ? [owner] : [];
    case "rounds":
      return [...(owner ? [owner] : []), ...active.filter((p) => e.reviewers.includes(p.pid)), ...reviewersOf(r).filter((p) => e.removed.includes(p.pid))];
    default:
      return owner ? [owner] : [];
  }
}

function what(r: Review, e: ReviewEvent, to?: Participant): string {
  const pubs = publications(r);
  const nameOf = (pid: Uid) => r.participants.find((p) => p.pid === pid)?.name ?? pid;
  switch (e.event) {
    case "publication": {
      const n = pubs.findIndex((x) => x.uid === e.round.uid) + 1;
      const approved = to?.role === "reviewer" ? voidedApproval(r, to.pid) : null;
      const again = approved ? `: you approved publication ${approved}, check it again` : ", to review";
      return `${displayName(r, e.round.author)} published publication ${n} (${e.round.scope === "architecture" ? "architecture" : "code"} review)${again}`;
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
    case "rounds": {
      const human = e.by ? `${e.by} (human)` : "The human (on another machine)";
      if (to && e.removed.includes(to.pid)) return `${human} removed you from the review: stop reviewing`;
      if (to?.role === "reviewer") return `${human} asks you to review publication ${pubs.length}`;
      const gone = e.removed.map(nameOf);
      return `${human} raised the round limit to ${e.maxRounds} rounds per reviewer${gone.length ? ` and removed ${gone.join(", ")} from the review` : ""}: the review goes on`;
    }
    case "closed":
      return `${e.by} closed the review`;
    case "reopened":
      return `${e.by} reopened the review`;
  }
}

export type PlannedDelivery =
  | { kind: "direct"; to: Participant; key: string; notify: DirectNotify; notification: Notification }
  | { kind: "relay"; to: Participant; key: string; notify: DirectNotify; notification: Notification; relayed: { participant: Participant; key: string }[] }
  | { kind: "remote"; to: Participant; via: string | null };

export type ContextOf = (p: Participant, key: string, local: LocalKey) => string;

/**
 * relay: false drops the message to the owner about its ephemeral reviewers. For a publication made here, the
 * owner's own lr publish already lists them, and that message would only wake the owner once more, late.
 */
export function planDeliveries(
  r: Review,
  e: ReviewEvent,
  targets: Participant[],
  keys: LocalKeys,
  context: ContextOf,
  opts: { relay?: boolean } = {},
): PlannedDelivery[] {
  const owner = ownerOf(r);
  const head = `LoopReview #${r.id} "${oneLine(r.title)}"`;
  const review = { id: r.id, uid: r.uid, title: r.title };
  const who = (p: Participant) => ({ pid: p.pid, role: p.role, name: p.name });
  const viaOwner = (p: Participant) => keys.get(p.pid)?.local.notify.kind === "owner";
  const relayed = targets.filter((p) => viaOwner(p) && !p.stopped);
  const out: PlannedDelivery[] = targets
    .filter((p) => !viaOwner(p))
    .map((p): PlannedDelivery => {
      const mine = keys.get(p.pid);
      if (!mine) return { kind: "remote", to: p, via: null };
      return {
        kind: "direct",
        to: p,
        key: mine.key,
        notify: mine.local.notify as DirectNotify,
        notification: {
          event: e.event,
          review,
          recipient: who(p),
          message: oneLine(`${head}: ${what(r, e, p)}. Resume with: lr resume --key ${mine.key}`),
          context: context(p, mine.key, mine.local),
        },
      };
    });
  if (opts.relay === false || !relayed.length || !owner) return out;
  // The owner relaunches its subagents only for events that ask them to review; otherwise its own notification is enough.
  if (targets.some((p) => p.pid === owner.pid)) {
    if (e.event !== "rounds" || !keys.get(owner.pid)) return out;
    out.splice(out.findIndex((d) => d.to.pid === owner.pid), 1);
  }
  const theirs = keys.get(owner.pid);
  if (!theirs) return [...out, ...relayed.map((p): PlannedDelivery => ({ kind: "remote", to: p, via: "owner" }))];
  const reviewers = relayed.map((p) => {
    const key = keys.get(p.pid)!.key;
    return { pid: p.pid, name: p.name, key, command: `lr resume --key ${key}`, mission: p.mission ?? null };
  });
  const list = reviewers.map((x) => `"${x.name}": ${x.command}${x.mission ? ` (mission: ${x.mission})` : ""}`).join("; ");
  out.push({
    kind: "relay",
    to: owner,
    key: theirs.key,
    notify: theirs.local.notify as DirectNotify,
    relayed: relayed.map((p) => ({ participant: p, key: keys.get(p.pid)!.key })),
    notification: {
      event: e.event,
      review,
      recipient: who(owner),
      message: oneLine(
        `${head}: ${what(r, e, owner)}. For ${reviewers.length > 1 ? "your reviewers" : "your reviewer"} on --notify owner, relaunch one subagent per reviewer with its key${reviewers.some((x) => x.mission) ? " and give it its mission" : ""}: ${list}`,
      ),
      context: context(owner, theirs.key, theirs.local),
      relay: { via: "owner", reviewers },
    },
  });
  return out;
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
    rounds: "round limit raised",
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
