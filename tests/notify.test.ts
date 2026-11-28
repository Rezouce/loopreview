import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Agents, type CreateResult } from "../src/core/agents.ts";
import type { Actor, Notify, Review, Uid } from "../src/core/model.ts";
import { commandProblem, parseNotify } from "../src/core/keys.ts";
import { buildContext } from "../src/core/context.ts";
import { Dispatcher, type Produced } from "../src/core/dispatch.ts";
import {
  deliver,
  expandCommand,
  notificationMarkdown,
  planDeliveries,
  recipients,
  type LocalKeys,
  type Notification,
  type PlannedDelivery,
  type ReviewEvent,
} from "../src/core/notify.ts";
import { Projects } from "../src/core/projects.ts";
import { Reviews } from "../src/core/reviews.ts";
import { createServer, listen } from "../src/server/server.ts";
import { hookServer, lines, lrWith, makeRepo, recorder, repoAt, repoFixture, sharedClones, TEST_DELIVERY, type HookServer, type Recorder, type Repo } from "./helpers.ts";

const manifest = { version: 1, review: "code", summary: "Exports the list as CSV." };
const human: Actor = { name: "Human Test", agent: false };

let hook: HookServer;
let scratch: string;
let script: string;

beforeAll(async () => {
  hook = await hookServer();
});
afterAll(async () => {
  await hook.close();
});
beforeEach(() => {
  hook.reply.clear();
  scratch = mkdtempSync(join(tmpdir(), "lr-notify-test-"));
  script = join(scratch, "hook.cjs");
  writeFileSync(
    script,
    [
      `const fs = require("fs");`,
      `const [mode, out, message, file] = process.argv.slice(2);`,
      `fs.writeFileSync(out, JSON.stringify({ message, file: file && fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null, pid: process.pid }));`,
      `if (mode === "fail") process.exit(3);`,
      `if (mode === "hang") setTimeout(() => {}, 60000);`,
    ].join("\n"),
  );
});
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const command = (mode: string, out: string) => `"${process.execPath}" "${script}" ${mode} "${out}" {message} {file}`;

const notification = (message: string): Notification => ({
  event: "publication",
  review: { id: 1, uid: "aaaaaaaaaa", title: "Export" },
  recipient: { pid: "bbbbbbbbbb", role: "reviewer", name: "reviewer 1" },
  message,
  context: "# Context\n\nThe whole context.",
});

describe("delivery by url", () => {
  it("succeeds on 2xx, fails on 500 and when the delay is exceeded", async () => {
    const n = notification("A publication to review.");
    expect(await deliver({ kind: "url", url: hook.url("/ok") }, n, { waitMs: 3000 })).toEqual({ ok: true });
    expect(hook.got("/ok")).toEqual([n]);

    hook.reply.set("/ko", 500);
    expect(await deliver({ kind: "url", url: hook.url("/ko") }, n, { waitMs: 3000 })).toEqual({ ok: false, error: "HTTP response 500" });

    hook.reply.set("/slow", "hang");
    const t0 = Date.now();
    expect(await deliver({ kind: "url", url: hook.url("/slow") }, n, { waitMs: 300 })).toEqual({ ok: false, error: "no response within 300 ms" });
    expect(Date.now() - t0).toBeLessThan(2500);

    const refused = await deliver({ kind: "url", url: "http://127.0.0.1:9/x" }, n, { waitMs: 3000 });
    expect(refused.ok).toBe(false);
  });

  it("closes the connection as soon as the code arrives, even if the body never ends", async () => {
    hook.reply.set("/stream", "stream");
    const t0 = Date.now();
    expect(await deliver({ kind: "url", url: hook.url("/stream") }, notification("x"), { waitMs: 3000 })).toEqual({ ok: true });
    expect(Date.now() - t0).toBeLessThan(2500);
    await vi.waitFor(() => expect(hook.closed("/stream")).toBe(1), { timeout: 3000 });
  });
});

describe("delivery by command", () => {
  it("succeeds when the command exits with 0, and passes it {message} and {file}", async () => {
    const out = join(scratch, "ok.json");
    const n = notification("A publication to review.");
    expect(await deliver({ kind: "cmd", command: command("ok", out) }, n, { waitMs: 10_000 })).toEqual({ ok: true });
    const got = JSON.parse(readFileSync(out, "utf8"));
    expect(got.message).toBe("A publication to review.");
    expect(got.file).toContain("# LoopReview: notification (publication)");
    expect(got.file).toContain('Recipient: reviewer "reviewer 1"');
    expect(got.file).toContain("A publication to review.");
    expect(got.file).toContain("The whole context.");
  });

  it("fails when the command exits with another code or does not exist", async () => {
    for (let i = 0; i < 5; i++) {
      const out = join(scratch, `fail-${i}.json`);
      expect(await deliver({ kind: "cmd", command: command("fail", out) }, notification("x"), { waitMs: 10_000 })).toEqual({
        ok: false,
        error: "the command exited with code 3",
      });
      expect(existsSync(out)).toBe(true);
    }
    const missing = await deliver({ kind: "cmd", command: "lr-command-that-does-not-exist {message}" }, notification("x"), { waitMs: 10_000 });
    expect(missing.ok).toBe(false);
  });

  it.skipIf(process.platform !== "win32")("runs a compound command to the end after lr exits (Windows)", async () => {
    const bundle = join(scratch, "notify.mjs");
    buildSync({ entryPoints: [fileURLToPath(new URL("../src/core/notify.ts", import.meta.url))], bundle: true, platform: "node", format: "esm", outfile: bundle, logLevel: "silent" });
    const done = join(scratch, "done.txt");
    const pwned = join(scratch, "pwned-batch");
    const n = notification(`title & echo PWNED > ${pwned} & rem`);
    const cmd = `ping -n 13 127.0.0.1 >NUL & echo done 50%> "${done}" & echo {message} > "${done}.msg"`;
    const runner = join(scratch, "runner.mjs");
    writeFileSync(
      runner,
      `const { deliver } = await import(${JSON.stringify(pathToFileURL(bundle).href)});
` +
        `const r = await deliver({ kind: "cmd", command: ${JSON.stringify(cmd)} }, ${JSON.stringify(n)}, { waitMs: 1000 });
` +
        `console.log(JSON.stringify(r));
`,
    );
    const t0 = Date.now();
    const child = spawnSync(process.execPath, [runner], { encoding: "utf8", timeout: 20_000 });
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout.trim())).toEqual({ ok: true });
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(existsSync(done)).toBe(false);
    await vi.waitFor(() => expect(existsSync(done)).toBe(true), { timeout: 30_000, interval: 500 });
    await vi.waitFor(() => expect(existsSync(`${done}.msg`)).toBe(true), { timeout: 5000 });
    expect(readFileSync(done, "utf8").trim()).toBe("done 50%");
    expect(readFileSync(`${done}.msg`, "utf8").trim()).toBe(`"${n.message}"`);
    expect(existsSync(pwned)).toBe(false);
  }, 60_000);

  it("succeeds when the command is still running after the delay, without waiting for it", async () => {
    const out = join(scratch, "hang.json");
    const t0 = Date.now();
    expect(await deliver({ kind: "cmd", command: command("hang", out) }, notification("x"), { waitMs: 1000 })).toEqual({ ok: true });
    expect(Date.now() - t0).toBeLessThan(5000);
    await vi.waitFor(() => expect(existsSync(out)).toBe(true), { timeout: 10_000 });
    const pid = JSON.parse(readFileSync(out, "utf8")).pid as number;
    process.kill(pid);
  });

  it("quotes {message} for the shell, with no possible injection (quotes, $, %, &)", async () => {
    const out = join(scratch, "quote.json");
    const pwned = join(scratch, "pwned");
    const message = `The owner's answer "ok": $HOME %PATH% 100% & echo x > ${pwned}1 ; touch ${pwned}2 $(touch ${pwned}3) \`touch ${pwned}4\` | ^ < end\\`;
    expect(await deliver({ kind: "cmd", command: command("ok", out) }, notification(message), { waitMs: 10_000 })).toEqual({ ok: true });
    const got = JSON.parse(readFileSync(out, "utf8"));
    expect(got.message).toBe(process.platform === "win32" ? message.replace(/"/g, "'") : message);
    for (const i of [1, 2, 3, 4]) expect(existsSync(`${pwned}${i}`)).toBe(false);
  });

  it("builds each platform's command: the values go through the environment", () => {
    const values = { message: `it's "ok" $HOME %PATH% & x\\`, file: "/tmp/n.md" };
    expect(expandCommand("notify {message} --file {file}", values, "linux")).toEqual({
      command: `notify "$LR_MESSAGE" --file "$LR_FILE"`,
      env: { LR_MESSAGE: values.message, LR_FILE: "/tmp/n.md" },
    });
    expect(expandCommand(`notify {message} {file}`, values, "win32")).toEqual({
      command: `notify "%LR_MESSAGE%" "%LR_FILE%"`,
      env: { LR_MESSAGE: `it's 'ok' $HOME %PATH% & x\\\\`, LR_FILE: "/tmp/n.md" },
    });
    expect(expandCommand("echo 100% %PATH% {message}", values, "win32").command).toBe(`echo 100%% %%PATH%% "%LR_MESSAGE%"`);
    expect(expandCommand("echo 100% {message}", values, "linux").command).toBe(`echo 100% "$LR_MESSAGE"`);
    expect(expandCommand("notify {message}", { message: "x", file: null }, "linux").env).toEqual({ LR_MESSAGE: "x", LR_FILE: "" });
  });

  it("refuses a glued or quoted marker, or a command ambiguous for cmd.exe, when saving as well as when sending", async () => {
    const both = [
      `echo "Note: {message}"`,
      `echo "{message}"`,
      `notify --file '{file}'`,
      `echo x{message}`,
      `echo \\{message} '`,
      `echo "a\\" {message} "`,
    ];
    const onlySh = [`echo 'Note: {message} x'`, `echo it's {message}`];
    const onlyWin = [`echo '"' {message}`, `echo ^"x" {message}`, `echo ^ {message}`, `echo "a {message}`];
    const check = (c: string, platform: NodeJS.Platform, refused: boolean) => {
      expect(commandProblem(c, platform) !== null, `${platform}: ${c}`).toBe(refused);
      if (refused) expect(() => expandCommand(c, { message: "x", file: "/f" }, platform), `${platform}: ${c}`).toThrow();
    };
    for (const c of both) for (const p of ["linux", "win32"] as const) check(c, p, true);
    for (const c of onlySh) (check(c, "linux", true), check(c, "win32", false));
    for (const c of onlyWin) check(c, "win32", true);
    for (const c of [`echo {message}`, `echo "Note:" {message} '{x}' {file}`, `"C:\\Program Files\\n.exe" {message}`, `echo $'\\' {message} '`]) {
      check(c, "win32", false);
    }
    expect(commandProblem(`echo "Note: {message} end"`, "win32")).toContain("lr quotes it itself. Put the marker bare");
    expect(commandProblem(`echo x{message}`, "linux")).toContain("must be a separate word");
    expect(commandProblem(`echo ^"x" {message}`, "win32")).toContain("on Windows, use neither ^ nor unclosed quotes in cmd:");
    for (const c of both) expect(() => parseNotify(`cmd:${c}`, "owner"), c).toThrow(/^--notify: /);
    const out = join(scratch, "never.json");
    const res = await deliver({ kind: "cmd", command: `"${process.execPath}" "${script}" ok "${out}" "Note: {message} end"` }, notification("x"), { waitMs: 5000 });
    expect(res).toEqual({ ok: false, error: expect.stringContaining("{message} is inside a quoted string") });
    expect(existsSync(out)).toBe(false);
  });

  const bypasses = [`echo '"' {message}`, `echo ^"x" {message}`, `echo \\{message} '`, `echo $'\\' {message} '`];

  it("runs nothing with the known bypasses, through the platform's shell", async () => {
    const pwned = join(scratch, "pwned-cmd");
    const message = `title & echo PWNED > ${pwned}1 & rem $(touch ${pwned}2) \`touch ${pwned}3\` ; touch ${pwned}4`;
    for (const c of bypasses) {
      const res = await deliver({ kind: "cmd", command: c }, notification(message), { waitMs: 3000 });
      expect(res.ok === false || res.ok === true, c).toBe(true);
    }
    for (const i of [1, 2, 3, 4]) expect(existsSync(`${pwned}${i}`), `${pwned}${i}`).toBe(false);
  });

  const hasSh = spawnSync("sh", ["-c", "exit 0"]).status === 0;
  it.skipIf(!hasSh)("quotes {message} and {file} for sh, with no injection ($(…), backticks, &, %, quotes)", () => {
    const slash = (p: string) => p.replace(/\\/g, "/");
    const out = slash(join(scratch, "sh.json"));
    const pwned = slash(join(scratch, "pwned-sh"));
    const message = `The owner's "x" $(touch ${pwned}1) \`touch ${pwned}2\` & touch ${pwned}3 ; touch ${pwned}4 %PATH% $HOME end\\`;
    const file = slash(join(scratch, `n'ote $(touch ${pwned.split("/").pop()}5) & x.md`));
    writeFileSync(file, "# Notification\n");
    const template = `"${slash(process.execPath)}" "${slash(script)}" ok "${out}" {message} {file}`;
    const { command, env } = expandCommand(template, { message, file }, "linux");
    expect(spawnSync("sh", ["-c", command], { cwd: scratch, env: { ...process.env, ...env } }).status).toBe(0);
    const got = JSON.parse(readFileSync(out, "utf8"));
    expect(got.message).toBe(message);
    expect(got.file).toBe("# Notification\n");
    for (const i of [1, 2, 3, 4, 5]) expect(existsSync(`${pwned}${i}`)).toBe(false);
  });

  it.skipIf(!hasSh)("runs nothing with the known bypasses, under sh", () => {
    const pwned = join(scratch, "pwned-sh-bypass").replace(/\\/g, "/");
    const message = `x $(touch ${pwned}1) \`touch ${pwned}2\` y ; touch ${pwned}3 & touch ${pwned}4`;
    const ran: string[] = [];
    for (const c of bypasses) {
      let expanded: ReturnType<typeof expandCommand>;
      try {
        expanded = expandCommand(c, { message, file: null }, "linux");
      } catch {
        continue;
      }
      ran.push(c);
      spawnSync("sh", ["-c", expanded.command], { cwd: scratch, env: { ...process.env, ...expanded.env } });
    }
    expect(ran).toEqual([`echo '"' {message}`, `echo ^"x" {message}`, `echo $'\\' {message} '`]);
    for (const i of [1, 2, 3, 4]) expect(existsSync(`${pwned}${i}`), `${pwned}${i}`).toBe(false);
  });
});

describe("review events", () => {
  let repo: Repo;
  let reviews: Reviews;
  let agents: Agents;
  let dispatcher: Dispatcher;
  let rec: Recorder;

  const csvRepo = repoFixture((r) => {
    r.write("src/csv.ts", lines(20));
    r.commit("init");
    r.git("checkout", "-q", "-b", "feat/csv");
    r.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',')\n"));
    r.commit("feat: csv");
  });

  beforeEach(() => {
    repo = csvRepo();
    reviews = new Reviews(repo.dir);
    agents = new Agents(reviews);
    rec = recorder();
    dispatcher = new Dispatcher(reviews, rec.delivery);
  });
  afterEach(() => repo.cleanup());

  const url = (path: string): Notify => ({ kind: "url", url: rec.url(path) });
  const send = (id: number, e: Produced, imported = false) => dispatcher.dispatch({ review: id, send: [e], ...(imported ? { imported: true as const } : {}) });
  const create = (path: string): CreateResult => agents.create({ payload: { title: "Export CSV", manifest }, baseDir: scratch, notify: url(path) });
  const republish = async (c: CreateResult, imported = false) => {
    repo.write("src/more.ts", `x ${Date.now()}\n`);
    repo.commit("more");
    const res = agents.publish(agents.key(c.key), { message: "Second pass.", manifestUnchanged: true }, scratch);
    return { res, reports: await send(res.review.id, { event: "publication", round: res.round }, imported) };
  };
  const local = (key: string) => reviews.store.readLocal().keys[key]!;
  const keysOf = (r: Review, skip: Uid[] = []): LocalKeys =>
    new Map(
      Object.entries(reviews.store.readLocal().keys)
        .filter(([, k]) => k.review === r.uid && !skip.includes(k.pid))
        .map(([key, k]) => [k.pid, { key, local: k }]),
    );
  const plan = (r: Review, e: ReviewEvent, skip: Uid[] = []) => planDeliveries(r, e, recipients(r, e), keysOf(r, skip), (p) => `context of ${p.name}`);
  const shape = (d: PlannedDelivery) => [d.kind, d.to.name, ...(d.kind === "relay" ? [d.relayed.map((x) => x.participant.name)] : [])];

  it("asks for a review only the reviewers with rounds left, and tells an approver its approval is voided", async () => {
    const c = create("/p/owner");
    const done = agents.startReviewing(c.review.uid, url("/p/done"), "done");
    const busy = agents.startReviewing(c.review.uid, url("/p/busy"), "busy");
    reviews.store.update(c.review.id, (r) => Object.assign(r, { maxRounds: 1 }));
    agents.publish(done, { publication: 1, verdict: "approve" }, scratch);
    agents.publish(busy, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 1, kind: "fix", body: "Wrong." }] }, scratch);
    const { res } = await republish(c);
    const r = reviews.get(res.review.id);
    const planned = plan(r, { event: "publication", round: res.round });
    expect(planned.map(shape)).toEqual([["direct", "done"]]);
    expect(planned[0]!.kind === "direct" && planned[0].notification.message).toContain("owner published publication 2 (code review): you approved publication 1, check it again");
  });

  it("plans who gets what without delivering anything", () => {
    const c = create("/p/owner");
    const r1 = agents.startReviewing(c.review.uid, url("/p/r1"));
    agents.startReviewing(c.review.uid, { kind: "owner" }, undefined, "Test the UI.");
    agents.startReviewing(c.review.uid, { kind: "owner" });
    const r = reviews.get(c.review.id);
    const pub = { event: "publication", round: r.rounds.at(-1)! } as const;

    expect(plan(r, pub).map(shape)).toEqual([
      ["direct", "reviewer 1"],
      ["relay", "owner", ["reviewer 2", "reviewer 3"]],
    ]);
    const [direct, relay] = plan(r, pub);
    expect(direct).toMatchObject({ key: r1.key, notify: url("/p/r1"), notification: { event: "publication", recipient: { role: "reviewer", name: "reviewer 1" }, context: "context of reviewer 1" } });
    expect(relay!.kind === "relay" && relay.notification.relay?.reviewers.map((x) => x.mission)).toEqual(["Test the UI.", null]);
    expect(relay!.kind === "relay" && relay.notification.context).toBe("context of owner");

    expect(plan(r, { event: "closed", by: "Human Test" }).map(shape)).toEqual([
      ["direct", "owner"],
      ["direct", "reviewer 1"],
    ]);
    expect(plan(r, { event: "reopened", by: "Human Test" }).map(shape)).toEqual([["direct", "owner"]]);
    expect(plan(r, { event: "stopped", pid: r1.participant.pid })).toEqual([
      expect.objectContaining({ kind: "direct", notification: expect.objectContaining({ message: expect.stringContaining("reviewer 1 stopped reviewing, without approving") }) }),
    ]);

    const owner = c.participant.pid;
    expect(plan(r, pub, [owner, r1.participant.pid]).map(shape)).toEqual([
      ["remote", "reviewer 1"],
      ["remote", "reviewer 2"],
      ["remote", "reviewer 3"],
    ]);
    expect(plan(r, pub, [owner]).map((d) => [d.kind, d.to.name, d.kind === "remote" ? d.via : null])).toEqual([
      ["direct", "reviewer 1", null],
      ["remote", "reviewer 2", "owner"],
      ["remote", "reviewer 3", "owner"],
    ]);
  });

  it("sends the events of one review one after the other", async () => {
    const c = create("/q/owner");
    let busy = 0;
    let most = 0;
    const order: string[] = [];
    const slow = new Dispatcher(reviews, async (_notify, n) => {
      most = Math.max(most, ++busy);
      await new Promise((resolve) => setTimeout(resolve, 30));
      order.push(n.event);
      busy--;
      return { ok: true };
    });
    const id = c.review.id;
    await Promise.all([
      slow.dispatch({ review: id, send: [{ event: "closed", by: "Human Test" }] }),
      slow.dispatch({ review: id, send: [{ event: "reopened", by: "Human Test" }] }),
      slow.dispatch({ review: id, send: [{ event: "relaunched", by: "Human Test", at: "2026-11-22T10:00:00.000Z" }] }),
    ]);
    expect(most).toBe(1);
    expect(order).toEqual(["closed", "reopened", "relaunched"]);
  });

  it("notifies active reviewers of a publication, with their key and their context", async () => {
    const c = create("/e1/owner");
    const r = agents.startReviewing(c.review.uid, url("/e1/reviewer"));
    const { reports } = await republish(c);
    expect(reports).toEqual([
      { event: "publication", recipient: { pid: r.participant.pid, role: "reviewer", name: "reviewer 1" }, via: `url:${rec.url("/e1/reviewer")}`, status: "sent", error: null },
    ]);
    const [n] = rec.got("/e1/reviewer");
    expect(n).toMatchObject({ event: "publication", review: { id: c.review.id, uid: c.review.uid, title: "Export CSV" }, recipient: { role: "reviewer", name: "reviewer 1" } });
    expect(n!.message).toBe(`LoopReview #${c.review.id} "Export CSV": owner published publication 2 (code review), to review. Resume with: lr resume --key ${r.key}`);
    expect(n!.context).toContain(`key \`${r.key}\``);
    expect(n!.context).toContain("publication 2");
    expect(rec.got("/e1/owner")).toEqual([]);
    expect(local(r.key).delivery.lastOk).toBeTruthy();
    expect(await send(c.review.id, { event: "publication", round: reviews.get(c.review.id).rounds.at(-1)! })).toEqual([]);
  });

  it("does not tell the owner about its own publication made here: its lr publish already lists the reviewers to relaunch", async () => {
    const c = create("/e2b/owner");
    const r1 = agents.startReviewing(c.review.uid, { kind: "owner" });
    const direct = agents.startReviewing(c.review.uid, url("/e2b/reviewer"));
    const { reports, res } = await republish(c);
    expect(reports.map((x) => [x.recipient.name, x.status])).toEqual([[direct.participant.name, "sent"]]);
    expect(rec.got("/e2b/owner")).toEqual([]);
    expect(local(r1.key).notified).toEqual([res.round.uid]);
    expect(buildContext(reviews, agents.key(c.key)).data.next.command).toBe(`lr resume --key ${r1.key}`);
  });

  it("relays to the owner, in one notification, those of the reviewers on --notify owner, with their key and mission, for a publication imported from another machine", async () => {
    const c = create("/e2/owner");
    const r1 = agents.startReviewing(c.review.uid, { kind: "owner" }, undefined, "Test the whole UI.");
    const r2 = agents.startReviewing(c.review.uid, { kind: "owner" });
    const { reports } = await republish(c, true);
    const via = `owner (url:${rec.url("/e2/owner")})`;
    expect(reports).toEqual([
      expect.objectContaining({ status: "sent", via, recipient: expect.objectContaining({ role: "reviewer", name: "reviewer 1" }) }),
      expect.objectContaining({ status: "sent", via, recipient: expect.objectContaining({ role: "reviewer", name: "reviewer 2" }) }),
    ]);
    const got = rec.got("/e2/owner");
    expect(got).toHaveLength(1);
    const n = got[0]!;
    expect(n).toMatchObject({ event: "publication", recipient: { role: "owner", name: "owner" } });
    expect(n.relay).toEqual({
      via: "owner",
      reviewers: [r1, r2].map((r, i) => ({
        pid: r.participant.pid,
        name: r.participant.name,
        key: r.key,
        command: `lr resume --key ${r.key}`,
        mission: i === 0 ? "Test the whole UI." : null,
      })),
    });
    expect(n.message).toBe(
      `LoopReview #${c.review.id} "Export CSV": owner published publication 2 (code review), to review. For your reviewers on --notify owner, ` +
        `relaunch one subagent per reviewer with its key and give it its mission: "reviewer 1": lr resume --key ${r1.key} (mission: Test the whole UI.); ` +
        `"reviewer 2": lr resume --key ${r2.key}`,
    );
    const markdown = notificationMarkdown(n);
    expect(markdown).toContain(
      `- Relay: "reviewer 1" is an ephemeral subagent (--notify owner): relaunch a subagent with \`lr resume --key ${r1.key}\`\n` +
        "  Its mission (give it to the subagent word for word): Test the whole UI.",
    );
    expect(markdown).toContain("  Its mission (give it to the subagent word for word): none, it reviews the whole branch");
    expect(n.context).toContain(
      `- **reviewer 1** · active · no verdict on the latest publication · 0/3 rounds\n  Mission: Test the whole UI.\n  Relaunch: \`lr resume --key ${r1.key}\``,
    );
    expect(local(r1.key).notified).toEqual([reviews.get(c.review.id).rounds.at(-1)!.uid]);
  });

  it("relays a raised round limit to the owner for its subagents, and stops a reviewer the request cannot reach", async () => {
    rec.reply.set("/e4/gone", 500);
    const c = create("/e4/owner");
    const eph = agents.startReviewing(c.review.uid, { kind: "owner" }, "eph");
    const gone = agents.startReviewing(c.review.uid, url("/e4/gone"), "gone");
    const r = reviews.get(c.review.id);
    const e: ReviewEvent = { event: "rounds", by: "Human Test", maxRounds: 4, reviewers: [eph.participant.pid, gone.participant.pid], removed: [] };
    const planned = plan(r, e);
    expect(planned.map(shape)).toEqual([
      ["direct", "gone"],
      ["relay", "owner", ["eph"]],
    ]);
    const relay = planned[1]!;
    expect(relay.kind === "relay" && relay.notification.message).toContain(`raised the round limit to 4 rounds per reviewer: the review goes on. For your reviewer on --notify owner, relaunch one subagent per reviewer with its key: "eph": lr resume --key ${eph.key}`);
    expect(plan(r, { event: "closed", by: "Human Test" }).map(shape)).toEqual([
      ["direct", "owner"],
      ["direct", "gone"],
    ]);
    const reports = await send(c.review.id, e);
    expect(reports.map((x) => [x.event, x.recipient.name, x.status, x.stopped ?? false])).toEqual([
      ["rounds", "gone", "failed", true],
      ["rounds", "eph", "sent", false],
      ["unreachable", "owner", "sent", false],
    ]);
  });

  it("stops an unreachable reviewer and notifies the owner", async () => {
    rec.reply.set("/e3/reviewer", 500);
    const c = create("/e3/owner");
    const r = agents.startReviewing(c.review.uid, url("/e3/reviewer"));
    const { reports } = await republish(c);
    expect(reports.map((x) => [x.event, x.recipient.role, x.status, x.stopped ?? false])).toEqual([
      ["publication", "reviewer", "failed", true],
      ["unreachable", "owner", "sent", false],
    ]);
    expect(reviews.get(c.review.id).participants.find((p) => p.pid === r.participant.pid)!.stopped).toMatchObject({ reason: "unreachable" });
    expect(local(r.key).delivery.lastError).toBe("HTTP response 500");
    const [n] = rec.got("/e3/owner");
    expect(n).toMatchObject({ event: "unreachable", recipient: { role: "owner" } });
    expect(n!.message).toContain("reviewer 1 is unreachable (HTTP response 500) and no longer reviews");
    expect(reviews.summary(reviews.get(c.review.id)).needsHuman).toContain("reviewer 1 is unreachable");
    expect((await republish(c)).reports).toEqual([]);
  });

  it("shows an unreachable owner in the view, then clears it on the next success", async () => {
    rec.reply.set("/e4/owner", 500);
    const c = create("/e4/owner");
    const r1 = agents.startReviewing(c.review.uid, url("/e4/r1"));
    const r2 = agents.startReviewing(c.review.uid, url("/e4/r2"));
    const res = agents.publish(agents.key(r1.key), { publication: 1, verdict: "comment", comments: [{ path: "src/csv.ts", line: 5, kind: "question", body: "Why?" }] }, scratch);
    const reports = await send(c.review.id, { event: "review", round: res.round });
    expect(reports).toEqual([expect.objectContaining({ event: "review", status: "failed", error: "HTTP response 500", recipient: expect.objectContaining({ role: "owner" }) })]);
    expect(rec.got("/e4/owner")[0]!.message).toContain("reviewer 1 sent their round on publication 1: comments");
    const s = reviews.summary(reviews.get(c.review.id));
    expect(s.ownerUnreachable).toEqual({ at: expect.any(String), error: "HTTP response 500" });
    expect(reviews.view(c.review.id, human).summary.ownerUnreachable?.error).toBe("HTTP response 500");
    expect(s.reviewers.every((x) => x.state === "active")).toBe(true);

    rec.reply.set("/e4/owner", 204);
    agents.stopReviewing(agents.key(r2.key));
    expect(await send(c.review.id, { event: "stopped", pid: r2.participant.pid })).toEqual([expect.objectContaining({ event: "stopped", status: "sent" })]);
    expect(rec.got("/e4/owner")[1]!.message).toContain("reviewer 2 stopped reviewing, without approving the latest publication");
    expect(reviews.summary(reviews.get(c.review.id)).ownerUnreachable).toBeNull();
    expect(local(c.key).delivery).toMatchObject({ lastError: null, lastOk: expect.any(String) });
  });

  it("does not stop relayed reviewers when the owner is unreachable, and records the failure on the owner", async () => {
    rec.reply.set("/e5/owner", 500);
    const c = create("/e5/owner");
    const r1 = agents.startReviewing(c.review.uid, { kind: "owner" });
    const r2 = agents.startReviewing(c.review.uid, { kind: "owner" });
    const { reports, res } = await republish(c, true);
    expect(reports.map((x) => [x.recipient.name, x.status, x.error, x.stopped ?? false])).toEqual([
      ["reviewer 1", "failed", "HTTP response 500", false],
      ["reviewer 2", "failed", "HTTP response 500", false],
    ]);
    expect(rec.got("/e5/owner")).toHaveLength(1);
    const s = reviews.summary(reviews.get(c.review.id));
    expect(s.reviewers.map((x) => x.state)).toEqual(["active", "active"]);
    expect(s.ownerUnreachable).toEqual({ at: expect.any(String), error: "HTTP response 500" });
    for (const r of [r1, r2]) expect(local(r.key).notified).toEqual([res.round.uid]);
  });

  it("sends only once the same event sent twice at the same time", async () => {
    rec.reply.set("/e6/reviewer", "hang");
    const c = create("/e6/owner");
    agents.startReviewing(c.review.uid, url("/e6/reviewer"));
    repo.write("src/more.ts", "x\n");
    repo.commit("more");
    const res = agents.publish(agents.key(c.key), { manifestUnchanged: true }, scratch);
    const both = await Promise.all([1, 2].map(() => new Dispatcher(reviews, rec.delivery).dispatch({ review: c.review.id, send: [{ event: "publication", round: res.round }] })));
    expect(rec.got("/e6/reviewer")).toHaveLength(1);
    expect(both.map((x) => x.filter((y) => y.event === "publication").length).sort()).toEqual([0, 1]);
  });

  it("does not stop an unreachable reviewer on closing or reopening, with no second notification to the owner", async () => {
    rec.reply.set("/e7/reviewer", 404);
    const c = create("/e7/owner");
    const r = agents.startReviewing(c.review.uid, url("/e7/reviewer"));
    reviews.setState(c.review.id, "closed");
    const closed = await send(c.review.id, { event: "closed", by: "Human Test" });
    expect(closed.map((x) => [x.event, x.recipient.role, x.status, x.stopped ?? false])).toEqual([
      ["closed", "owner", "sent", false],
      ["closed", "reviewer", "failed", false],
    ]);
    expect(local(r.key).delivery.lastError).toBe("HTTP response 404");
    reviews.setState(c.review.id, "open");
    expect((await send(c.review.id, { event: "reopened", by: "Human Test" })).map((x) => x.recipient.role)).toEqual(["owner"]);
    expect(rec.got("/e7/owner").map((n) => n.event)).toEqual(["closed", "reopened"]);
    const s = reviews.summary(reviews.get(c.review.id));
    expect(s.reviewers[0]!.state).toBe("active");
    expect(s.needsHuman).toBeNull();
  });

  it("quotes the review title and the participant's name in {message}, with no injection", async () => {
    const pwned = join(scratch, "pwned-title");
    const title = `Export $(touch ${pwned}1) \`touch ${pwned}2\` & echo x > ${pwned}3 & rem %PATH% "q" 'a' ; touch ${pwned}4`;
    const name = `R "x" & ver & $(id) %OS% 'y' ; ls`;
    const ownerOut = join(scratch, "owner.json");
    const reviewerOut = join(scratch, "reviewer.json");
    const c = agents.create({ payload: { title, manifest }, baseDir: scratch, notify: { kind: "cmd", command: command("ok", ownerOut) } });
    const r = agents.startReviewing(c.review.uid, { kind: "cmd", command: command("ok", reviewerOut) }, name);
    dispatcher = new Dispatcher(reviews, TEST_DELIVERY);
    const shown = (s: string) => (process.platform === "win32" ? s.replace(/"/g, "'") : s);

    const { reports } = await republish(c);
    expect(reports).toEqual([expect.objectContaining({ status: "sent" })]);
    expect(JSON.parse(readFileSync(reviewerOut, "utf8")).message).toBe(
      shown(`LoopReview #${c.review.id} "${title}": owner published publication 2 (code review), to review. Resume with: lr resume --key ${r.key}`),
    );

    const sent = agents.publish(agents.key(r.key), { publication: 2, verdict: "comment", comments: [{ path: "src/csv.ts", line: 5, kind: "question", body: "?" }] }, scratch);
    expect(await send(c.review.id, { event: "review", round: sent.round })).toEqual([expect.objectContaining({ status: "sent" })]);
    expect(JSON.parse(readFileSync(ownerOut, "utf8")).message).toBe(
      shown(`LoopReview #${c.review.id} "${title}": ${name} sent their round on publication 2: comments. Resume with: lr resume --key ${c.key}`),
    );
    for (const i of [1, 2, 3, 4]) expect(existsSync(`${pwned}${i}`)).toBe(false);
  });
});

describe("lr publish and lr sync", () => {
  let bare: string;
  let a: Repo;
  let b: Repo;
  const clones = sharedClones();
  let rec: Recorder;
  const lr = (dir: string, ...argv: string[]) => lrWith({ delivery: rec.delivery }, dir, ...argv);

  beforeEach(() => {
    rec = recorder();
    const dirs = clones();
    bare = dirs.bare;
    a = repoAt(dirs.a);
    b = repoAt(dirs.b);
  });
  afterEach(() => {
    a.cleanup();
    b.cleanup();
    rmSync(bare, { recursive: true, force: true });
  });

  const file = (data: unknown) => {
    const f = join(scratch, `p-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(f, JSON.stringify(data));
    return f;
  };
  const json = async (dir: string, ...argv: string[]) => {
    const res = await lr(dir, ...argv, "--json");
    expect(res.err).toBe("");
    expect(res.code).toBe(0);
    return res.json();
  };

  it("lr close and lr close --undo notify like the web UI", async () => {
    const owner = await json(a.dir, "publish", "--file", file({ title: "Export CSV", manifest }), "--notify", `url:${rec.url("/cl/owner")}`);
    await json(a.dir, "start-reviewing", owner.uid, "--notify", `url:${rec.url("/cl/reviewer")}`);

    const closed = await lr(a.dir, "close", "--key", owner.key);
    expect(closed.code).toBe(0);
    expect(closed.out).toBe(
      `Review #${owner.id} closed.\nNotifications:\n` +
        `  closing → owner "owner": notified (url:${rec.url("/cl/owner")})\n` +
        `  closing → reviewer "reviewer 1": notified (url:${rec.url("/cl/reviewer")})\n`,
    );
    expect(rec.got("/cl/owner")[0]!.message).toContain("owner closed the review");
    expect(rec.got("/cl/reviewer").map((n) => n.event)).toEqual(["closed"]);

    const reopened = await json(a.dir, "close", "--key", owner.key, "--undo");
    expect(reopened.notifications).toEqual([expect.objectContaining({ event: "reopened", status: "sent", recipient: expect.objectContaining({ role: "owner" }) })]);
    expect(rec.got("/cl/owner").map((n) => n.event)).toEqual(["closed", "reopened"]);
    expect(rec.got("/cl/reviewer")).toHaveLength(1);
  });

  it("prints the result of each delivery without exiting with an error", async () => {
    rec.reply.set("/c1/reviewer", 500);
    const owner = await json(a.dir, "publish", "--file", file({ title: "Export CSV", manifest }), "--notify", `url:${rec.url("/c1/owner")}`);
    await json(a.dir, "start-reviewing", owner.uid, "--notify", `url:${rec.url("/c1/reviewer")}`);
    a.write("src/more.ts", "x\n");
    a.commit("more");
    const res = await lr(a.dir, "publish", "--key", owner.key, "--file", file({ manifestUnchanged: true,  message: "Second pass." }));
    expect(res.code).toBe(0);
    expect(res.out).toContain(`Notifications:\n  publication → reviewer "reviewer 1": failed (url:${rec.url("/c1/reviewer")}): HTTP response 500; reviewer 1 is unreachable and no longer reviews\n`);
    expect(res.out).toContain(`  unreachable reviewer → owner "owner": notified (url:${rec.url("/c1/owner")})\n`);
    expect(res.out).toContain("Human decision needed: no consensus: reviewer 1 is unreachable without approving");
  });

  it("lr sync notifies local participants of imported events, only once", async () => {
    const owner = await json(a.dir, "publish", "--file", file({ title: "Export CSV", manifest }), "--notify", `url:${rec.url("/s/owner")}`);
    expect((await json(a.dir, "sync")).notifications).toEqual([]);
    expect((await json(b.dir, "sync")).notifications).toEqual([]);

    const reviewer = (await json(b.dir, "start-reviewing", owner.uid, "--notify", `url:${rec.url("/s/reviewer")}`)).you.key as string;
    const sent = await json(b.dir, "publish", "--key", reviewer, "--file", file({ publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Escape it." }] }));
    expect(sent.notifications).toEqual([expect.objectContaining({ event: "review", status: "remote", recipient: expect.objectContaining({ role: "owner" }) })]);
    await json(b.dir, "sync");
    expect(rec.got("/s/owner")).toEqual([]);

    const first = await json(a.dir, "sync");
    expect(first.notifications).toEqual([expect.objectContaining({ event: "review", status: "sent", recipient: expect.objectContaining({ role: "owner" }) })]);
    expect(rec.got("/s/owner").map((n) => n.event)).toEqual(["review"]);
    expect(rec.got("/s/owner")[0]!.message).toContain("reviewer 1 sent their round on publication 1: changes requested");
    expect((await json(a.dir, "sync")).notifications).toEqual([]);
    expect(rec.got("/s/owner")).toHaveLength(1);

    a.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',').escape()\n"));
    a.commit("fix");
    const pub = await json(a.dir, "publish", "--key", owner.key, "--file", file({ manifestUnchanged: true,  replies: [{ thread: "T1", action: "fixed", body: "Escaped." }] }));
    expect(pub.notifications).toEqual([expect.objectContaining({ event: "publication", status: "remote" })]);
    a.git("push", "-q", "origin", "feat");
    await json(a.dir, "sync");
    b.git("fetch", "-q", "origin");
    b.git("branch", "-q", "-f", "feat", "origin/feat");
    const onB = await json(b.dir, "sync");
    expect(onB.notifications).toEqual([expect.objectContaining({ event: "publication", status: "sent", recipient: expect.objectContaining({ role: "reviewer" }) })]);
    expect(rec.got("/s/reviewer")).toHaveLength(1);
    expect(rec.got("/s/reviewer")[0]!.message).toContain("owner published publication 2");
    expect((await json(b.dir, "sync")).notifications).toEqual([]);
    expect(rec.got("/s/reviewer")).toHaveLength(1);
  }, 120_000);

  const catchUp = () => {
    a.git("push", "-q", "origin", "feat");
    b.git("fetch", "-q", "origin");
    b.git("branch", "-q", "-f", "feat", "origin/feat");
  };
  const publishOnA = async (key: string, n: number) => {
    a.write("src/more.ts", `pass ${n}\n`);
    a.commit(`pass ${n}`);
    return json(a.dir, "publish", "--key", key, "--file", file({ manifestUnchanged: true,  message: `Pass ${n}.` }));
  };

  it("lr sync: several imported publications give one notification, and imported stops notify the owner", async () => {
    rec.reply.set("/m/r2", 500);
    const owner = await json(a.dir, "publish", "--file", file({ title: "Export CSV", manifest }), "--notify", `url:${rec.url("/m/owner")}`);
    await json(a.dir, "sync");
    await json(b.dir, "sync");
    const r1 = (await json(b.dir, "start-reviewing", owner.uid, "--notify", `url:${rec.url("/m/r1")}`)).you.key as string;
    await json(b.dir, "start-reviewing", owner.uid, "--notify", `url:${rec.url("/m/r2")}`);
    await json(b.dir, "sync");
    await json(a.dir, "sync");

    const p2 = await publishOnA(owner.key, 2);
    const p3 = await publishOnA(owner.key, 3);
    expect([p2, p3].map((p) => p.notifications.map((x: { status: string }) => x.status))).toEqual([["remote", "remote"], ["remote", "remote"]]);
    catchUp();
    await json(a.dir, "sync");
    const onB = await json(b.dir, "sync");
    expect(onB.notifications.map((x: { event: string; recipient: { name: string }; status: string }) => [x.event, x.recipient.name, x.status])).toEqual([
      ["publication", "reviewer 1", "sent"],
      ["publication", "reviewer 2", "failed"],
    ]);
    expect(onB.notifications[1].stopped).toBe(true);
    expect(rec.got("/m/r1").map((n) => n.message)).toEqual([expect.stringContaining("owner published publication 3")]);
    const localB = JSON.parse(readFileSync(join(b.dir, ".git", "loopreview", "local.json"), "utf8")).keys[r1];
    expect(localB.notified).toEqual(expect.arrayContaining([p2.publication.uid, p3.publication.uid]));

    expect((await json(b.dir, "stop-reviewing", "--key", r1)).notifications).toEqual([expect.objectContaining({ event: "stopped", status: "remote" })]);
    await json(b.dir, "sync");
    expect(rec.got("/m/owner")).toEqual([]);
    const onA = await json(a.dir, "sync");
    expect(onA.notifications.map((x: { event: string; status: string }) => [x.event, x.status])).toEqual([
      ["stopped", "sent"],
      ["unreachable", "sent"],
    ]);
    expect(rec.got("/m/owner").map((n) => n.message)).toEqual([
      expect.stringContaining("reviewer 1 stopped reviewing, without approving the latest publication"),
      expect.stringContaining("reviewer 2 is unreachable and no longer reviews"),
    ]);
    expect((await json(a.dir, "sync")).notifications).toEqual([]);
  }, 180_000);

  it("lr sync: a relaunch done elsewhere notifies the owner once, and stops the reviewers who joined before it", async () => {
    const owner = await json(a.dir, "publish", "--file", file({ title: "Export CSV", manifest }), "--notify", `url:${rec.url("/rl/owner")}`);
    await json(a.dir, "sync");
    await json(b.dir, "sync");
    const r = (await json(a.dir, "start-reviewing", owner.uid, "--notify", `url:${rec.url("/rl/r")}`)).you.key as string;
    const onB = new Reviews(b.dir);
    const relaunched = onB.relaunch(onB.resolveId(owner.uid)).relaunchedAt!;
    await json(b.dir, "sync");

    const first = await json(a.dir, "sync");
    expect(first.notifications).toEqual([expect.objectContaining({ event: "relaunched", status: "sent", recipient: expect.objectContaining({ role: "owner" }) })]);
    expect(rec.got("/rl/owner").map((n) => n.message)).toEqual([expect.stringContaining("The human (on another machine) relaunched the reviewers")]);
    expect(rec.got("/rl/r")).toEqual([]);
    const onA = new Reviews(a.dir);
    const reviewer = onA.get(onA.resolveId(owner.uid)).participants.find((p) => p.role === "reviewer")!;
    expect(reviewer.stopped).toEqual({ at: relaunched, reason: "relaunched" });
    expect((await lr(a.dir, "publish", "--key", r, "--file", file({ publication: 1, verdict: "approve" }))).err).toContain("You are no longer reviewing");
    expect((await json(a.dir, "sync")).notifications).toEqual([]);
    expect(rec.got("/rl/owner")).toHaveLength(1);
    await json(b.dir, "sync");
    expect(onB.get(onB.resolveId(owner.uid)).participants.find((p) => p.role === "reviewer")!.stopped).toEqual({ at: relaunched, reason: "relaunched" });
  }, 120_000);

  it('the "Sync" button (POST /sync) notifies the owner of imported rounds', async () => {
    const owner = await json(a.dir, "publish", "--file", file({ title: "Export CSV", manifest }), "--notify", `url:${rec.url("/btn/owner")}`);
    await json(a.dir, "sync");
    await json(b.dir, "sync");
    const r = (await json(b.dir, "start-reviewing", owner.uid, "--notify", `url:${rec.url("/btn/r")}`)).you.key as string;
    await json(b.dir, "publish", "--key", r, "--file", file({ publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Escape it." }] }));
    await json(b.dir, "sync");

    const configDir = mkdtempSync(join(tmpdir(), "lr-config-"));
    const projects = new Projects(configDir);
    const P = `/api/p/${projects.add(a.dir).project.id}`;
    const local = createServer({ projects, webDir: null, pollMs: 0, delivery: rec.delivery });
    const base = `http://127.0.0.1:${await listen(local.server, 0)}`;
    try {
      const res = await fetch(`${base}${P}/sync`, { method: "POST", headers: { "content-type": "application/json", "x-loopreview": "1" }, body: "{}" });
      expect(res.status).toBe(200);
      await local.deliveries();
      expect(rec.got("/btn/owner").map((n) => n.event)).toEqual(["review"]);
    } finally {
      await local.close();
      rmSync(configDir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("notifications from the web UI", () => {
  it("notifies the owner of a round sent, an approval and a closing by the human", async () => {
    const repo = makeRepo();
    const configDir = mkdtempSync(join(tmpdir(), "lr-config-"));
    try {
      repo.write("a.ts", lines(10));
      repo.commit("init");
      repo.git("checkout", "-q", "-b", "feat");
      repo.write("a.ts", lines(10).replace("line 3\n", "line 3!\n"));
      repo.commit("feat");
      const agents = new Agents(new Reviews(repo.dir));
      const c = agents.create({ payload: { title: "Export", manifest }, baseDir: scratch, notify: { kind: "url", url: hook.url("/h/owner") } });
      agents.startReviewing(c.review.uid, { kind: "url", url: hook.url("/h/reviewer") });
      const projects = new Projects(configDir);
      const P = `/api/p/${projects.add(repo.dir).project.id}`;
      const local = createServer({ projects, webDir: null, pollMs: 0, delivery: TEST_DELIVERY });
      const base = `http://127.0.0.1:${await listen(local.server, 0)}`;
      const call = async (method: string, path: string, body?: unknown) => {
        const res = await fetch(base + P + path, { method, headers: { "content-type": "application/json", "x-loopreview": "1" }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
        expect(res.status).toBe(200);
        return res.json();
      };
      try {
        await call("POST", `/reviews/${c.review.id}/threads`, { path: "a.ts", start: 3, kind: "question", body: "Why?" });
        await call("POST", `/reviews/${c.review.id}/submit`, { verdict: "comment" });
        await local.deliveries();
        const [n] = hook.got("/h/owner");
        expect(n).toMatchObject({ event: "review", recipient: { role: "owner", name: "owner" } });
        expect(n!.message).toContain("Human Test (human) sent their round: comments");
        expect(n!.message).toContain(`lr resume --key ${c.key}`);

        await call("POST", `/reviews/${c.review.id}/submit`, { verdict: "approve" });
        await local.deliveries();
        expect(hook.got("/h/owner")[1]).toMatchObject({ event: "approved" });

        await call("PATCH", `/reviews/${c.review.id}`, { state: "closed" });
        await local.deliveries();
        expect(hook.got("/h/owner")[2]).toMatchObject({ event: "closed" });
        expect(hook.got("/h/reviewer").map((x) => x.event)).toEqual(["closed"]);
        await call("PATCH", `/reviews/${c.review.id}`, { state: "open" });
        await local.deliveries();
        expect(hook.got("/h/owner")[3]).toMatchObject({ event: "reopened" });
        expect(hook.got("/h/reviewer")).toHaveLength(1);

        hook.reply.set("/h/owner", 503);
        await call("PATCH", `/reviews/${c.review.id}`, { state: "closed" });
        await local.deliveries();
        expect((await call("GET", `/reviews/${c.review.id}`)).summary.ownerUnreachable).toMatchObject({ error: "HTTP response 503" });
      } finally {
        await local.close();
      }
    } finally {
      repo.cleanup();
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});
