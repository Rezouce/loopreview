import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMAND_NAMES, COMMAND_OPTIONS, COMMON_OPTIONS, SKILLS } from "../src/cli/main.ts";
import { Projects } from "../src/core/projects.ts";
import { Reviews } from "../src/core/reviews.ts";
import { CONFIG_DIR, lines, lr, lrWith, repoFixture, type Repo } from "./helpers.ts";

let repo: Repo;
let scratch: string;

const csvRepo = repoFixture((r) => {
  r.write("src/csv.ts", lines(20));
  r.commit("init");
  r.git("checkout", "-q", "-b", "feat/csv");
  r.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',')\n"));
  r.commit("feat: csv");
});

beforeEach(() => {
  repo = csvRepo();
  scratch = mkdtempSync(join(tmpdir(), "lr-cli-"));
});
afterEach(() => {
  repo.cleanup();
  rmSync(scratch, { recursive: true, force: true });
});

const NOTIFY = "url:http://127.0.0.1:9/hook";
const manifest = {
  version: 1,
  review: "code",
  summary: "Exports the list in CSV format.",
  attention: [{ level: "breaking", text: "The separator becomes a comma.", refs: ["csv"] }],
  components: [{ id: "csv", name: "Export CSV", status: "added", files: ["src/**"] }],
};

let n = 0;
function file(data: unknown): string {
  const path = join(scratch, `p${++n}.json`);
  writeFileSync(path, JSON.stringify(data));
  return path;
}

const ok = async (...argv: string[]) => {
  const res = await lr(repo.dir, ...argv);
  if (res.code !== 0) throw new Error(`lr ${argv.join(" ")}: ${res.err}`);
  return res;
};

async function create(payload: unknown = { title: "Export CSV", autoApprove: true, manifest }) {
  return (await ok("publish", "--file", file(payload), "--notify", NOTIFY, "--json")).json() as { key: string; uid: string; id: number };
}

async function join_(uid: string, ...more: string[]): Promise<string> {
  return (await ok("start-reviewing", uid, "--notify", "owner", "--json", ...more)).json().you.key;
}

describe("CLI", () => {
  it("shows the help and answers an unknown or removed command with the list of commands", async () => {
    expect((await lr(repo.dir, "help")).out).toContain("lr <command>");
    for (const old of ["open", "list", "show", "describe", "diff", "comment", "reply", "resolve", "reopen", "submit", "threads", "feedback", "wait", "push", "pull", "link", "pr", "guide"]) {
      const res = await lr(repo.dir, old);
      expect(res.code, old).toBe(2);
      expect(res.err).toContain(`Unknown command: ${old}. Commands: publish, start-reviewing, resume, stop-reviewing, close, auto-approve, create-pr, install-skills`);
    }
    expect((await lr(repo.dir, "publish", "--file", "x.json", "--as", "codex")).code).toBe(2);
    expect((await lr(repo.dir, "resume", "--human")).code).toBe(2);
    expect((await lr(repo.dir, "publish")).err).toContain("--file is required");
  });

  it("creates the review, prints the owner key and adds the repository to the projects", async () => {
    const res = await ok("publish", "--file", file({ title: "Export CSV", manifest }), "--notify", NOTIFY);
    expect(res.out).toContain("Review #1 created: feat/csv → main (base: the repository's default branch)");
    expect(res.out).toContain("Publication 1: revision 1");
    expect(res.out).toContain("manifest version 1 (code review)");
    expect(res.out).toMatch(/^Web UI: http:\/\/127\.0\.0\.1:4747\/#\/p\/[0-9a-f]{10}\/r\/1 \(needs lr serve running; use the port it prints\)$/m);
    const key = /^\s+([a-z2-7]{10}\.[a-z2-7]{10}\.[a-z2-7]{10})$/m.exec(res.out)?.[1];
    expect(key).toBeTruthy();
    expect(res.out).toContain("Keep it");
    const uid = new Reviews(repo.dir).list()[0]!.uid;
    expect(res.out).toContain(`lr start-reviewing ${uid} --notify owner`);
    const local = JSON.parse(readFileSync(new Reviews(repo.dir).store.localFile, "utf8"));
    expect(local.keys[key!].notify).toEqual({ kind: "url", url: "http://127.0.0.1:9/hook" });
    const listed = new Projects(CONFIG_DIR).list().map((p) => p.path.toLowerCase());
    expect(listed).toContain(resolve(repo.dir).toLowerCase());
  });

  it("requires --notify, accepts LR_NOTIFY and refuses invalid contacts", async () => {
    const payload = file({ title: "Export CSV", manifest });
    const missing = await lr(repo.dir, "publish", "--file", payload);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("--notify is required (or the LR_NOTIFY variable)");
    expect((await lr(repo.dir, "publish", "--file", payload, "--notify", "owner")).err).toContain("for reviewers only");
    expect((await lr(repo.dir, "publish", "--file", payload, "--notify", "none")).err).toContain("does not exist");
    expect(new Reviews(repo.dir).list()).toEqual([]);
    const res = await lrWith({ env: { LR_NOTIFY: "cmd:echo {message}" } }, repo.dir, "publish", "--file", payload, "--json");
    expect(res.code, res.err).toBe(0);
    const local = new Reviews(repo.dir).store.readLocal();
    expect(local.keys[res.json().key]!.notify).toEqual({ kind: "cmd", command: "echo {message}" });
    expect(res.json().url).toMatch(/^http:\/\/127\.0\.0\.1:4747\/#\/p\/[0-9a-f]{10}\/r\/1$/);
  });

  it("refuses creation on a detached HEAD, on the base or when a review is already open, and lists the errors", async () => {
    repo.git("checkout", "-q", "--detach");
    expect((await lr(repo.dir, "publish", "--file", file({ title: "x", manifest }), "--notify", NOTIFY)).err).toContain("HEAD is detached");
    repo.git("checkout", "-q", "main");
    expect((await lr(repo.dir, "publish", "--file", file({ title: "x", manifest }), "--notify", NOTIFY)).err).toContain("which is the base");
    repo.git("checkout", "-q", "feat/csv");
    const bad = await lr(repo.dir, "publish", "--file", file({ manifest: { version: 1 }, verdict: "approve", extra: 1 }), "--notify", NOTIFY);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("Publish rejected, nothing was saved (4 errors)");
    expect(bad.err).toContain("  - verdict: reviewers only (lr start-reviewing)");
    expect(bad.err).toContain("  - extra: unknown field");
    expect(bad.err).toContain("  - title: expected a non-empty string (got: missing)");
    expect(bad.err).toContain("  - manifest.review: expected one of: architecture, code");
    writeFileSync(join(scratch, "broken.json"), "{ title: 1");
    expect((await lr(repo.dir, "publish", "--file", join(scratch, "broken.json"), "--notify", NOTIFY)).err).toContain("unreadable JSON");
    const { id, uid } = await create();
    const again = await lr(repo.dir, "publish", "--file", file({ title: "x", manifest }), "--notify", NOTIFY);
    expect(again.err).toContain(`A review is already open on feat/csv: #${id} (uid ${uid}). Use its owner's key`);
  });

  it("plays a full loop between the owner and a reviewer", async () => {
    const owner = await create();
    const start = await ok("start-reviewing", owner.uid.slice(0, 5), "--notify", "owner");
    expect(start.out).toContain(`You are reviewing review #${owner.id} as "reviewer 1"`);
    expect(start.out).toContain("## Manifest");
    expect(start.out).toContain("## Code to review: publication 1, revision 1");
    expect(start.out).toMatch(/git diff [0-9a-f]{40}\.\.[0-9a-f]{40}/);
    const reviewer = /reviewer key[^\n]*\n\s+(\S+)/.exec(start.out)![1]!;
    expect(start.out).toContain("## Attention points (1)");
    expect(start.out).toContain("Still to answer: point 0.");
    expect(start.out).toContain('"attention": [\n    {\n      "point": 0,\n      "answer": "verified"');

    const round = {
      publication: 1,
      verdict: "changes",
      body: "One blocking point.",
      comments: [
        { path: "src/csv.ts", line: 5, kind: "fix", body: "No escaping." },
        { target: "@component:csv", kind: "question", body: "Why here?" },
      ],
    };
    const unanswered = await lr(repo.dir, "publish", "--key", reviewer, "--file", file(round));
    expect(unanswered.err).toContain(
      '  - attention: point 0 (breaking: "The separator becomes a comma.") has no answer from you: add {"point": 0, "answer": "verified", ' +
        '"note": "what you checked"} (answer: verified, not-verified or out-of-scope)',
    );
    const sent = await ok("publish", "--key", reviewer, "--file", file({
      ...round,
      attention: [{ point: 0, answer: "verified", note: "Checked the callers: none parses the old separator." }],
    }));
    expect(sent.out).toContain("Round sent: changes requested on revision 1, 2 threads (T1, T2), 0 replies, 1 attention point answered.");
    expect(sent.out).toContain("Ready for PR: no");
    expect(sent.out).toContain(`lr resume --key ${reviewer}`);

    const resumed = await ok("resume", "--key", owner.key);
    expect(resumed.out).toContain("## Rounds received since your last publication (1)");
    expect(resumed.out).toContain("### T1 · src/csv.ts L5 · To fix (blocking) · open");
    expect(resumed.out).toContain('### T2 · Component "Export CSV" · Question · open');
    expect(resumed.out).toContain(`lr publish --key ${owner.key} --file reply.json`);
    expect(resumed.out).toContain(
      "- **Point 0** (breaking): The separator becomes a comma.\n  - reviewer 1: **verified**. Checked the callers: none parses the old separator.",
    );
    expect(resumed.out).toContain("- Point 0 (breaking: The separator becomes a comma.): **verified**. Checked the callers");

    repo.write("src/csv.ts", "// header\n" + lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    const fix = repo.commit("fix: escape");
    const pub = await ok("publish", "--key", owner.key, "--file", file({ manifestUnchanged: true, 
      replies: [{ thread: "T1", action: "fixed", commit: fix, body: "Escaped." }, { thread: "T2", body: "It is the export module." }],
      message: "Fixes.",
    }));
    expect(pub.out).toContain("Publication 2 saved: revision 2");
    expect(pub.out).toContain("2 replies");

    const ctx = (await ok("resume", "--key", reviewer, "--json")).json();
    expect(ctx.published.lastReviewed.revision).toBe(1);
    expect(ctx.threads.find((t: { id: string }) => t.id === "T1")).toMatchObject({ status: "fixed", line: 6, outdated: true });
    expect(ctx.rounds).toHaveLength(1);
    expect(ctx.next.example.publication).toBe(2);
    expect(ctx.toAnswer).toEqual([]);
    expect(ctx.next.example.attention).toBeUndefined();
    await ok("publish", "--key", reviewer, "--file", file({ publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }, { thread: "T2", action: "resolve" }] }));

    const done = (await ok("resume", "--key", owner.key, "--json")).json();
    expect(done.summary).toMatchObject({ readyForPr: true, approvedBy: ["reviewer 1"] });
    expect(done.next.command).toBe(`lr create-pr --key ${owner.key}`);
    // Once the PR is recorded, the owner is told it exists, with its URL and no command to run.
    new Reviews(repo.dir).setPr(done.summary.id, "https://github.com/acme/app/pull/9");
    const created = await ok("resume", "--key", owner.key);
    expect(created.out).toContain("- Ready for PR: yes · PR created: https://github.com/acme/app/pull/9");
    expect(created.out).toContain("The pull request is created: https://github.com/acme/app/pull/9. Nothing is left to do in lr");
    expect(created.out).not.toContain("lr create-pr");
    // A commit made after the PR still has to be published: the PR step does not hide it.
    repo.write("after-pr.txt", "x\n");
    repo.commit("after the PR");
    const after = await ok("resume", "--key", owner.key);
    expect(after.out).toContain("1 unpublished commit(s): the reviewers do not see them");
    expect(after.out).not.toContain("The pull request is created");
    repo.git("reset", "-q", "--hard", "HEAD~1");

    const stop = await ok("stop-reviewing", "--key", reviewer);
    expect(stop.out).toContain("now only accepts lr resume");
    expect((await lr(repo.dir, "publish", "--key", reviewer, "--file", file({ revision: 2, verdict: "approve" }))).err).toContain("now only accepts lr resume");
    expect((await lr(repo.dir, "resume", "--key", reviewer)).code).toBe(0);
  });

  it("tells a late notification about what the key already read from new activity", async () => {
    const owner = await create();
    const reviewer = await join_(owner.uid);
    expect((await ok("resume", "--key", owner.key, "--json")).json().unchanged).toBe(false);
    const fresh = (await ok("resume", "--key", owner.key, "--json")).json();
    expect(fresh.unchanged).toBe(true);
    expect(fresh.next.text).toMatch(/^Nothing new since your last call with this key/);

    await ok("publish", "--key", reviewer, "--file", file({ publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "No escaping." }], attention: [{ point: 0, answer: "out-of-scope" }] }));
    const round = await ok("resume", "--key", owner.key);
    expect(round.out).toContain("- Since your last call with this key: new activity");
    expect(round.out).not.toContain("Nothing new since");
    expect(round.out).toContain(`lr publish --key ${owner.key} --file reply.json`);

    const reviews0 = new Reviews(repo.dir);
    reviews0.update(reviews0.store.list().find((x) => x.uid === owner.uid)!.id, { maxRounds: 7 });
    expect((await ok("resume", "--key", owner.key, "--json")).json().unchanged).toBe(false);
    const late = await ok("resume", "--key", owner.key);
    expect(late.out).toContain("- Since your last call with this key: nothing new");
    expect(late.out).toContain("keep your contact working: the human can still comment. Otherwise: Handle each open thread");

    const other = await join_(owner.uid);
    await ok("resume", "--key", owner.key);
    await ok("publish", "--key", other, "--file", file({ publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 8, kind: "fix", body: "Unseen by the owner." }], attention: [{ point: 0, answer: "out-of-scope" }] }));

    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    const fix = repo.commit("fix: escape");
    await ok("publish", "--key", owner.key, "--file", file({ manifestUnchanged: true,  replies: [{ thread: "T1", action: "fixed", commit: fix, body: "Escaped." }] }));
    const unseen = (await ok("resume", "--key", owner.key, "--json")).json();
    expect(unseen.unchanged).toBe(false);
    expect(unseen.threads.map((t: { id: string }) => t.id)).toContain("T2");
    await ok("publish", "--key", owner.key, "--file", file({ manifestUnchanged: true,  replies: [{ thread: "T2", body: "Will do." }] }));
    expect((await ok("resume", "--key", owner.key, "--json")).json().unchanged).toBe(true);
    const r = (await ok("resume", "--key", reviewer, "--json")).json();
    expect(r.unchanged).toBe(false);

    const reviews = new Reviews(repo.dir);
    const review = reviews.store.list().find((x) => x.uid === owner.uid)!;
    reviews.store.update(review.id, (x) => {
      x.threads[0]!.comments.push({ id: 99, uid: "humancomment", author: { name: "Human", agent: false }, body: "One more thing.", at: new Date().toISOString(), draft: false });
    });
    expect((await ok("resume", "--key", owner.key, "--json")).json().unchanged).toBe(false);
  });

  it("refuses unknown keys and options meant for another use", async () => {
    const owner = await create();
    const fake = `${owner.uid}.aaaaaaaaaa.bbbbbbbbbb`;
    expect((await lr(repo.dir, "resume", "--key", fake)).err).toContain("Unknown key here");
    expect((await lr(repo.dir, "resume", "--key", "whatever")).err).toContain("Invalid key");
    expect((await lr(repo.dir, "publish", "--key", owner.key, "--file", file({ manifestUnchanged: true, }), "--notify", NOTIFY)).err).toContain("lr resume --key K --notify");
    expect((await lr(repo.dir, "publish", "--file", file({}), "--branch", "x", "--notify", NOTIFY)).err).toContain("--branch goes with --key");
    const reviewer = await join_(owner.uid);
    expect((await lr(repo.dir, "publish", "--key", reviewer, "--file", file({ revision: 1, verdict: "approve" }), "--branch", "x")).err).toContain("for the owner only");
    expect((await lr(repo.dir, "close", "--key", reviewer)).err).toContain("for the owner only");
    expect((await lr(repo.dir, "stop-reviewing", "--key", owner.key)).err).toContain("for reviewers only");
    expect((await lr(repo.dir, "create-pr", "--key", reviewer)).err).toContain("for the owner only");
    expect((await lr(repo.dir, "start-reviewing", "--notify", "owner")).code).toBe(2);
  });

  it("updates the contact with resume --notify", async () => {
    const owner = await create();
    const reviewer = await join_(owner.uid, "--name", "checker");
    const res = await ok("resume", "--key", reviewer, "--notify", "url:https://example.invalid/r");
    expect(res.out).toContain("Contact updated: url:https://example.invalid/r");
    expect(res.out).toContain('- You: reviewer "checker"');
    expect((await ok("resume", "--key", reviewer, "--json")).json().you.notify).toBe("url:https://example.invalid/r");
    await lrWith({ env: { LR_NOTIFY: "cmd:x" } }, repo.dir, "resume", "--key", reviewer);
    expect((await ok("resume", "--key", reviewer, "--json")).json().you.notify).toBe("url:https://example.invalid/r");
    expect((await lr(repo.dir, "resume", "--key", owner.key, "--notify", "owner")).err).toContain("for reviewers only");
  });

  it("gives a reviewer its --mission, keeps it across resumes and refuses an empty one", async () => {
    const owner = await create();
    const empty = await lr(repo.dir, "start-reviewing", owner.uid, "--notify", "owner", "--mission", "   ");
    expect(empty.code).not.toBe(0);
    expect(empty.err).toContain("--mission expects a text: what this reviewer should focus on (leave the option out to review the whole branch).");
    expect((await lr(repo.dir, "start-reviewing", owner.uid, "--notify", "owner", "--mission")).code).toBe(2);

    const start = await ok("start-reviewing", owner.uid, "--notify", "owner", "--name", "ui", "--mission", "Test the whole UI.");
    expect(start.out).toContain("## Your mission\n\nTest the whole UI.\n");
    const key = /reviewer key[^\n]*\n\s+(\S+)/.exec(start.out)![1]!;
    const again = (await ok("resume", "--key", key, "--json")).json();
    expect(again.you).toMatchObject({ name: "ui", mission: "Test the whole UI." });
    expect(again.reviewers).toEqual([expect.objectContaining({ name: "ui", mission: "Test the whole UI.", relaunch: null })]);
    const plain = (await ok("start-reviewing", owner.uid, "--notify", "owner", "--json")).json();
    expect(plain.you.mission).toBeNull();
    expect((await ok("resume", "--key", plain.you.key)).out).toContain("## Your mission\n\nNo mission given: review the whole branch");

    const ctx = await ok("resume", "--key", owner.key);
    expect(ctx.out).toContain(`- **ui** · active · no verdict on the latest publication · 0/3 rounds\n  Mission: Test the whole UI.\n  Relaunch: \`lr resume --key ${key}\``);
    expect((await ok("resume", "--key", owner.key, "--json")).json().reviewers.map((x: { relaunch: string }) => x.relaunch)).toEqual([
      `lr resume --key ${key}`,
      `lr resume --key ${plain.you.key}`,
    ]);
    expect((await ok("help")).out).toContain("start-reviewing <id> --notify <contact> [--name n] [--mission <text>]");
  });

  it("closes and reopens the review", async () => {
    const owner = await create();
    expect((await ok("close", "--key", owner.key)).out).toMatch(/^Review #1 closed\.\nNotifications:\n  closing → owner "owner": failed/);
    expect((await lr(repo.dir, "close", "--key", owner.key)).err).toContain("is already closed");
    expect((await lr(repo.dir, "start-reviewing", owner.uid, "--notify", "owner")).err).toContain("is closed");
    expect((await lr(repo.dir, "publish", "--key", owner.key, "--file", file({ manifestUnchanged: true,  message: "x" }))).err).toContain("is closed");
    expect((await ok("resume", "--key", owner.key)).out).toContain("lr close --key");
    expect((await ok("close", "--key", owner.key, "--undo")).out).toMatch(/^Review #1 reopened\.\nNotifications:\n  reopening → owner "owner": /);
  });

  it("create-pr --dry-run refuses a review that is not ready, then prints the command and the body", async () => {
    const owner = await create({ title: "Export CSV", description: "For the accountants.", manifest });
    const notReady = await lr(repo.dir, "create-pr", "--key", owner.key, "--dry-run");
    expect(notReady.code).toBe(1);
    expect(notReady.err).toContain("is not ready for PR: no reviewer");
    const reviewer = await join_(owner.uid);
    await ok("publish", "--key", reviewer, "--file", file({ publication: 1, verdict: "approve", attention: [{ point: 0, answer: "out-of-scope" }] }));
    const waiting = await ok("resume", "--key", owner.key, "--json");
    expect(waiting.json().summary).toMatchObject({ readyForPr: false, awaitingUser: true, autoApprove: false, notReady: "no approval from the user yet" });
    expect(waiting.json().next).toMatchObject({ command: `lr auto-approve --key ${owner.key}` });
    expect(waiting.json().next.text).toContain("Send the user the Web UI link");
    expect((await lr(repo.dir, "create-pr", "--key", owner.key, "--dry-run")).err).toContain("is not ready for PR: no approval from the user yet");
    expect((await lr(repo.dir, "auto-approve", "--key", reviewer)).err).toContain("for the owner only");
    const switched = await ok("auto-approve", "--key", owner.key);
    expect(switched.out).toContain("is auto-approved: the agents' approval is enough for the PR");
    expect(switched.out).toContain(`Next step: The agents approved and the review is auto-approved (the user said they will not review). Create the PR`);
    expect(switched.out).toContain(`lr create-pr --key ${owner.key}`);
    expect((await lr(repo.dir, "auto-approve", "--key", owner.key)).err).toContain("already auto-approved");
    expect((await ok("resume", "--key", owner.key)).out).toContain("- User's approval: not needed (auto-approved");
    repo.write("src/csv.ts", lines(21));
    repo.commit("not published");
    expect((await lr(repo.dir, "create-pr", "--key", owner.key, "--dry-run")).err).toContain("1 commit not yet published by the owner");
    repo.git("reset", "-q", "--hard", "HEAD~1");
    const dry = await ok("create-pr", "--key", owner.key, "--dry-run");
    expect(dry.out).toContain('gh pr create --base main --head feat/csv --title "Export CSV" --body-file <body>');
    expect(dry.out).toContain(
      "For the accountants.\n\nExports the list in CSV format.\n\n### Attention points\n\n- **Breaking**: The separator becomes a comma. (`csv`)\n\n" +
        "---\nReviewed locally with LoopReview: 1 publication, 0 threads resolved, approved by reviewer 1. Auto-approved: the user did not review it.",
    );
    expect(dry.out).toContain("the branch feat/csv is not pushed");
    expect((await lr(repo.dir, "create-pr", "--key", owner.key)).err).toContain("git push -u origin feat/csv");
    expect((await lr(repo.dir, "create-pr", "--key", owner.key, "--force")).code).toBe(2);
  });

  it("create-pr refuses a branch that no longer contains the published head", async () => {
    const owner = await create();
    const reviewer = await join_(owner.uid);
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    const fixSha = repo.commit("fix");
    await ok("publish", "--key", owner.key, "--file", file({ manifestUnchanged: true,  message: "Fix." }));
    await ok("publish", "--key", reviewer, "--file", file({ publication: 2, verdict: "approve", attention: [{ point: 0, answer: "verified" }] }));
    expect((await ok("create-pr", "--key", owner.key, "--dry-run")).code).toBe(0);
    repo.git("reset", "-q", "--hard", "HEAD~1");
    const behind = (await lr(repo.dir, "create-pr", "--key", owner.key, "--dry-run")).err;
    expect(behind).toContain(`The local branch feat/csv is behind the published head. To catch up with the published head: git merge --ff-only ${fixSha}.`);
    expect(behind).toContain("To undo a published commit: catch up first, then git revert <commit sha> and lr publish");
    expect((await lr(repo.dir, "publish", "--key", owner.key, "--file", file({ manifestUnchanged: true,  message: "Going back." }))).err).toContain("would move the review back");
    repo.write("src/csv.ts", lines(22));
    repo.commit("something else");
    const res = await lr(repo.dir, "create-pr", "--key", owner.key, "--dry-run");
    expect(res.code).toBe(1);
    expect(res.err).toMatch(/is not ready for PR: the branch no longer contains the reviewed commit \([0-9a-f]{8}, reset or rebase since it was published\): publish the current state/);
    const old = await lr(repo.dir, "publish", "--key", reviewer, "--file", file({ revision: 1, verdict: "approve" }));
    expect(old.err).toContain("revision: replaced by publication");
    expect((await ok("publish", "--key", owner.key, "--file", file({ manifestUnchanged: true,  message: "Current state." }))).out).toContain("Publication 3 saved: revision 3");
  });

  it("lr sync stays local without a remote", async () => {
    await create();
    const res = await ok("sync");
    expect(res.out).toContain("No origin remote");
    expect(res.out).toContain("snapshot saved");
    expect((await lr(repo.dir, "sync", "--remote", "nope")).err).toContain("Unknown remote");
  });
});

describe("skills", () => {
  const root = fileURLToPath(new URL("../skills/", import.meta.url));
  const read = (name: string) => readFileSync(join(root, name, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");

  it("have a header readable by Claude Code and Codex", () => {
    for (const name of SKILLS) {
      const head = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(read(name));
      expect(head, name).not.toBeNull();
      expect(head![1]).toBe(name);
      expect(head![2]!.length).toBeGreaterThan(40);
    }
  });

  it("only cite commands and options that exist", () => {
    for (const name of SKILLS) {
      const text = read(name);
      const uses = [...text.matchAll(/\blr ([a-z][a-z-]*)((?: +[^\s`|#]+)*)/g)];
      expect(uses.length, name).toBeGreaterThan(5);
      for (const [all, cmd, rest] of uses) {
        expect(COMMAND_NAMES, `${name}: ${all}`).toContain(cmd);
        const allowed = [...Object.keys(COMMAND_OPTIONS[cmd as keyof typeof COMMAND_OPTIONS]), ...COMMON_OPTIONS];
        for (const opt of rest!.match(/--[a-z-]+/g) ?? []) expect(allowed, `${name}: ${all}`).toContain(opt.slice(2));
      }
      expect(text).not.toMatch(/--as\b|--human\b|\blr (open|submit|describe|comment|reply|wait|feedback|guide|push|pull|link|pr)\b/);
    }
  });

  it("moves skills off ~/.codex/skills, even when an earlier lr self-update asks for it with --dir", async () => {
    const config = mkdtempSync(join(tmpdir(), "lr-config-"));
    const home = mkdtempSync(join(tmpdir(), "lr-home-"));
    const env = { LR_HOME: config };
    const legacy = join(home, ".codex", "skills");
    const agentsDir = join(home, ".agents", "skills");
    const saved = () => JSON.parse(readFileSync(join(config, "skills.json"), "utf8")).targets;
    try {
      mkdirSync(join(legacy, "loopreview-owner"), { recursive: true });
      writeFileSync(join(config, "skills.json"), JSON.stringify({ targets: [legacy] }));
      expect((await lrWith({ env, home }, scratch, "install-skills", "--local")).code).toBe(0);
      expect(existsSync(join(legacy, "loopreview-owner"))).toBe(true);
      expect(saved()).toContain(legacy);
      const res = await lrWith({ env, home }, scratch, "install-skills", "--dir", legacy, "--json");
      expect(res.code, res.err).toBe(0);
      expect(res.json().written).toEqual(SKILLS.map((n) => join(agentsDir, n, "SKILL.md")));
      expect(res.json().removed).toEqual([join(legacy, "loopreview-owner")]);
      expect(existsSync(join(legacy, "loopreview-owner"))).toBe(false);
      expect(saved()).not.toContain(legacy);
      expect(saved()).toContain(agentsDir);
    } finally {
      rmSync(config, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("install into --dir, globally or locally for every harness, and remember the targets", async () => {
    const config = mkdtempSync(join(tmpdir(), "lr-config-"));
    const home = mkdtempSync(join(tmpdir(), "lr-home-"));
    const env = { LR_HOME: config };
    try {
      const dir = join(scratch, "skills");
      const res = await lrWith({ env, home }, repo.dir, "install-skills", "--dir", dir);
      expect(res.code, res.err).toBe(0);
      expect(res.out).toContain(`Skills installed:
  ${dir}
`);
      for (const name of SKILLS) {
        expect(readFileSync(join(dir, name, "SKILL.md"), "utf8")).toBe(readFileSync(join(root, name, "SKILL.md"), "utf8"));
        expect(res.out).toContain(`    ${name}
`);

      }
      writeFileSync(join(dir, SKILLS[0]!, "old.md"), "x");
      await lrWith({ env, home }, repo.dir, "install-skills", "--dir", dir);
      expect(existsSync(join(dir, SKILLS[0]!, "old.md"))).toBe(false);

      mkdirSync(join(home, ".codex", "skills", "loopreview-owner"), { recursive: true });
      const global = await lrWith({ env, home }, scratch, "install-skills", "--json");
      expect(global.code, global.err).toBe(0);
      const homes = [join(home, ".claude", "skills"), join(home, ".agents", "skills")];
      expect(global.json()).toEqual({
        scope: "global",
        written: homes.flatMap((h) => SKILLS.map((s) => join(h, s, "SKILL.md"))),
        removed: [join(home, ".codex", "skills", "loopreview-owner")],
      });
      for (const h of homes) expect(readFileSync(join(h, "loopreview-owner", "manifest.md"), "utf8")).toBe(readFileSync(join(root, "loopreview-owner", "manifest.md"), "utf8"));
      expect(existsSync(join(home, ".codex", "skills", "loopreview-owner"))).toBe(false);
      expect((await lrWith({ env, home }, scratch, "install-skills", "--global")).out).toContain(`  ${homes[1]} (Codex, Gemini CLI, OpenCode, Cursor…)
    loopreview-owner
`);

      const project = join(scratch, "project");
      mkdirSync(project);
      const local = await lrWith({ env, home }, project, "install-skills", "--local");
      expect(local.code, local.err).toBe(0);
      expect(local.out).toContain("Skills installed (local):");
      for (const d of [".claude", ".agents"]) expect(existsSync(join(project, d, "skills", "loopreview-reviewer", "SKILL.md"))).toBe(true);

      expect((await lrWith({ env, home }, scratch, "install-skills", "--local", "--global")).err).toContain("mutually exclusive");
      const old = await lrWith({ env, home }, scratch, "install-skills", "--for", "codex");
      expect(old.code).toBe(2);
      expect(old.err).toContain("--for was removed: lr install-skills now installs for every harness at once");
      expect(JSON.parse(readFileSync(join(config, "skills.json"), "utf8")).targets).toEqual([
        dir,
        ...homes,
        join(project, ".claude", "skills"),
        join(project, ".agents", "skills"),
      ]);
    } finally {
      rmSync(config, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});
