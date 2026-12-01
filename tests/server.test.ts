import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Projects } from "../src/core/projects.ts";
import { createServer, listen, type LocalServer } from "../src/server/server.ts";
import { fakeLaunch, featureRepo, MANIFEST, type Repo } from "./helpers.ts";

let repo: Repo;
let home: string;
let local: LocalServer;
let port: number;

afterEach(async () => {
  await local?.close();
  repo?.cleanup();
  rmSync(home, { recursive: true, force: true });
});

async function start() {
  repo = featureRepo();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
  const web = mkdtempSync(join(tmpdir(), "lr-web-"));
  writeFileSync(join(web, "index.html"), "<!doctype html>");
  local = createServer({ projects: new Projects(home), webDir: web, launch: fakeLaunch(), watch: false });
  port = await listen(local.server, 0);
}

async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-loopreview": "1" }) {
  const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}

describe("server", () => {
  it("adds a project, creates an evaluation, runs its agents and serves the scored view", async () => {
    await start();
    const { body: added } = await api("POST", "/projects", { path: repo.dir });
    const pid = added.project.id;
    const { body: br } = await api("GET", `/projects/${pid}/branches`);
    expect(br.defaultBase).toBe("main");
    expect(br.current).toBe("feature");
    const { body: commits } = await api("GET", `/projects/${pid}/commits?base=main&head=feature`);
    expect(commits.commits.map((c: any) => c.subject)).toEqual(["Double f"]);

    const created = await api("POST", `/projects/${pid}/evals`, { base: "main", head: "feature", intent: "x", agents: [{ runner: "claude", criteria: ["bugs"] }], manifest: MANIFEST });
    expect(created.body).toEqual({ id: 1 });
    await local.idle();
    const { body: view } = await api("GET", `/projects/${pid}/evals/1`);
    expect(view.evaluation.agents[0].status).toBe("done");
    expect(view.files.length).toBe(3);
    const { body: list } = await api("GET", `/projects/${pid}/evals`);
    expect(list.evaluations[0]).toMatchObject({ id: 1, status: "done", scores: { bugs: 3 } });
    const { body: projects } = await api("GET", "/projects");
    expect(projects.projects[0]).toMatchObject({ id: pid, evaluations: 1, running: 0 });

    expect((await api("POST", `/projects/${pid}/evals/1/agents/a1/rerun`)).status).toBe(200);
    await local.idle();
    expect((await api("GET", `/projects/${pid}/evals/1/agents/a1/log`)).status).toBe(200);
    expect((await api("DELETE", `/projects/${pid}/evals/1`)).status).toBe(200);
    expect((await api("GET", `/projects/${pid}/evals/1`)).status).toBe(404);
  });

  it("takes a manifest whose paths start from the repository root, and serves its files", async () => {
    await start();
    repo.write("docs/shot.png", "PNG");
    const { body: added } = await api("POST", "/projects", { path: repo.dir });
    const pid = added.project.id;
    const created = await api("POST", `/projects/${pid}/evals`, {
      base: "main",
      head: "feature",
      intent: "",
      agents: [{ runner: "claude", criteria: ["bugs"] }],
      manifest: { task: "Double f.", proofs: [{ kind: "media", title: "Screen", media: "m1" }], media: [{ title: "Screen", after: "docs/shot.png" }] },
    });
    expect(created.status).toBe(200);
    await local.idle();
    const { body: view } = await api("GET", `/projects/${pid}/evals/1`);
    expect(view.evaluation.intent).toBe("Double f.");
    const res = await fetch(`http://127.0.0.1:${port}/api/projects/${pid}/evals/1/files/1-shot.png`);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(await res.text()).toBe("PNG");
    expect((await fetch(`http://127.0.0.1:${port}/api/projects/${pid}/evals/1/files/..%2Fspec.json`)).status).toBe(404);
    const bad = await api("POST", `/projects/${pid}/evals`, { base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["bugs"] }], manifest: { risks: [{}] } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("risks[0].text");
  });

  it("prepares an evaluation without agents, then starts it with the agents chosen on its page", async () => {
    await start();
    const { body: added } = await api("POST", "/projects", { path: repo.dir });
    const pid = added.project.id;
    const created = await api("POST", `/projects/${pid}/evals`, { base: "main", head: "feature", manifest: MANIFEST });
    expect(created.body).toEqual({ id: 1 });
    await local.idle();
    const { body: list } = await api("GET", `/projects/${pid}/evals`);
    expect(list.evaluations[0].status).toBe("draft");

    const bad = await api("POST", `/projects/${pid}/evals/1/start`, { agents: [{ runner: "claude", effort: "huge", criteria: ["bugs"] }] });
    expect(bad.status).toBe(400);
    expect((await api("POST", `/projects/${pid}/evals/1/start`, { agents: [{ runner: "claude", model: "opus", effort: "max", criteria: ["bugs"] }] })).status).toBe(200);
    await local.idle();
    const { body: view } = await api("GET", `/projects/${pid}/evals/1`);
    expect(view.evaluation.agents[0]).toMatchObject({ model: "opus", effort: "max", status: "done" });
    expect((await api("POST", `/projects/${pid}/evals/1/start`, { agents: [{ runner: "claude", criteria: ["bugs"] }] })).status).toBe(409);
  });

  it("survives a malformed URL", async () => {
    await start();
    expect((await fetch(`http://127.0.0.1:${port}/%E0`)).status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
  });

  it("answers errors with their status", async () => {
    await start();
    const { body: added } = await api("POST", "/projects", { path: repo.dir });
    const bad = await api("POST", `/projects/${added.project.id}/evals`, { base: "main", head: "main", agents: [{ runner: "claude", criteria: ["bugs"] }], manifest: MANIFEST });
    expect(bad).toEqual({ status: 400, body: { error: "main has no change compared to main." } });
    expect((await api("GET", "/projects/nope/evals")).status).toBe(404);
  });

  it("refuses writes without the header and requests for another host", async () => {
    await start();
    expect((await api("POST", "/projects", { path: repo.dir }, {})).status).toBe(403);
    const status = await new Promise<number>((resolve) =>
      http.get({ host: "127.0.0.1", port, path: "/api/projects", headers: { host: "evil.example:80" } }, (res) => resolve(res.statusCode!)),
    );
    expect(status).toBe(403);
  });
});
