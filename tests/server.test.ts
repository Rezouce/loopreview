import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { browse, Projects } from "../src/core/projects.ts";
import { Reviews } from "../src/core/reviews.ts";
import { createServer, listen, type LocalServer } from "../src/server/server.ts";
import { lines, makeRepo, type Repo } from "./helpers.ts";

let repo: Repo;
let local: LocalServer;
let base: string;
let reviews: Reviews;
let projects: Projects;
let configDir: string;
let pid: string;
let P: string;

beforeEach(async () => {
  repo = makeRepo();
  repo.write("a.ts", lines(10));
  repo.commit("init");
  repo.git("checkout", "-q", "-b", "feat");
  repo.write("a.ts", lines(10).replace("line 3\n", "line 3!\n"));
  repo.commit("feat");
  reviews = new Reviews(repo.dir);
  configDir = mkdtempSync(join(tmpdir(), "lr-config-"));
  projects = new Projects(configDir);
  pid = projects.add(repo.dir).project.id;
  P = `/api/p/${pid}`;
  local = createServer({ projects, webDir: null, pollMs: 0 });
  const port = await listen(local.server, 0);
  base = `http://127.0.0.1:${port}`;
});
afterEach(async () => {
  await local.close();
  repo.cleanup();
  rmSync(configDir, { recursive: true, force: true });
});

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-loopreview": "1" }) =>
  fetch(base + path, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });

describe("API des revues", () => {
  it("crée une revue, commente, prévisualise et envoie", async () => {
    const created = await (await call("POST", `${P}/reviews`, { base: "main", head: "feat" })).json();
    expect(created).toEqual({ id: 1, existing: false });

    const view = await (await call("GET", `${P}/reviews/1`)).json();
    expect(view.files[0]).toMatchObject({ path: "a.ts", additions: 1, deletions: 1, lineCount: 10 });
    expect(view.me.name).toBe("Humain Test");

    const t = await (await call("POST", `${P}/reviews/1/threads`, { path: "a.ts", start: 3, kind: "question", body: "Pourquoi ?" })).json();
    expect(t.id).toBe(1);
    const prev = await (await call("POST", `${P}/reviews/1/preview`, { verdict: "comment" })).json();
    expect(prev.markdown).toContain("Pourquoi ?");

    const round = await (await call("POST", `${P}/reviews/1/submit`, { verdict: "comment" })).json();
    expect(round.threadIds).toEqual([1]);
    const fb = await (await call("GET", `${P}/reviews/1/rounds/${round.id}/feedback`)).json();
    expect(fb.markdown).toContain("Question");

    const file = await (await call("GET", `${P}/reviews/1/file?path=a.ts&side=old`)).json();
    expect(file.lines[2]).toBe("line 3");
  });

  it("refuse les écritures sans en-tête et les hôtes inconnus", async () => {
    const r = await call("POST", `${P}/reviews`, { base: "main", head: "feat" }, {});
    expect(r.status).toBe(403);
    const status = await new Promise<number>((resolve, reject) => {
      const u = new URL(base);
      http
        .get({ hostname: u.hostname, port: u.port, path: "/api/projects", headers: { host: "evil.example" } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        })
        .on("error", reject);
    });
    expect(status).toBe(403);
  });

  it("renvoie des erreurs lisibles", async () => {
    const r = await call("GET", `${P}/reviews/42`);
    expect(r.status).toBe(404);
    expect((await r.json()).error).toContain("#42");
    await call("POST", `${P}/reviews`, { base: "main", head: "feat" });
    const bad = await call("POST", `${P}/reviews/1/threads`, { path: "a.ts", start: 50, body: "x" });
    expect(bad.status).toBe(400);
    expect((await call("GET", "/api/p/0123456789/reviews")).status).toBe(404);
  });

  it("prévient les pages ouvertes quand un agent écrit", async () => {
    await call("POST", `${P}/reviews`, { base: "main", head: "feat" });
    const ctrl = new AbortController();
    const res = await fetch(base + "/api/events", { signal: ctrl.signal });
    const reader = res.body!.getReader();
    await reader.read();
    reviews.addThread(1, { name: "claude", agent: true }, { path: "a.ts", start: 1, body: "via CLI" });
    let text = "";
    const deadline = Date.now() + 3000;
    while (!text.includes("event: change") && Date.now() < deadline) {
      const { value } = await reader.read();
      text += new TextDecoder().decode(value);
    }
    ctrl.abort();
    expect(text).toContain(`"project":"${pid}"`);
    expect(text).toContain('"id":1');
  });
  it("signale une écriture de l'interface une seule fois, avec l'onglet d'origine", async () => {
    await call("POST", `${P}/reviews`, { base: "main", head: "feat" });
    const ctrl = new AbortController();
    const res = await fetch(base + "/api/events", { signal: ctrl.signal });
    const reader = res.body!.getReader();
    await reader.read();
    await call("POST", `${P}/reviews/1/threads`, { path: "a.ts", start: 1, body: "depuis la page" }, { "x-loopreview": "1", "x-loopreview-client": "onglet1" });
    let text = "";
    // La surveillance du stockage voit aussi l'écriture : on lui laisse le temps de (ne pas) signaler.
    const deadline = Date.now() + 600;
    while (Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), deadline - Date.now()))]);
      if (!chunk || chunk.done) break;
      text += new TextDecoder().decode(chunk.value);
    }
    ctrl.abort();
    expect(text).toContain(`"origin":"onglet1"`);
    expect(text.split("event: change").length - 1).toBe(1);
  });

  it("ne signale aucun changement pour un aperçu, qui n'écrit rien", async () => {
    await call("POST", `${P}/reviews`, { base: "main", head: "feat" });
    const ctrl = new AbortController();
    const res = await fetch(base + "/api/events", { signal: ctrl.signal });
    const reader = res.body!.getReader();
    await reader.read();
    await call("POST", `${P}/reviews/1/preview`, { verdict: "comment" });
    await call("POST", "/api/projects", { path: repo.dir });
    let text = "";
    const deadline = Date.now() + 3000;
    while (!text.includes("event: change") && Date.now() < deadline) {
      const { value } = await reader.read();
      text += new TextDecoder().decode(value);
    }
    ctrl.abort();
    // Le premier événement vient de l'ajout de projet, pas de l'aperçu.
    expect(text).toContain('data: {"project":null,"id":null,"origin":null}');
    expect(text).not.toContain('"id":1');
  });

  it("ouvre une revue au nom de l'agent qui a écrit la branche", async () => {
    const created = await (await call("POST", `${P}/reviews`, { base: "main", head: "feat", author: { name: "codex", agent: true } })).json();
    const view = await (await call("GET", `${P}/reviews/${created.id}`)).json();
    expect(view.review.author).toEqual({ name: "codex", agent: true });
    expect(view.me.name).toBe("Humain Test");
    const bad = await call("POST", `${P}/reviews`, { base: "main", head: "feat", author: { name: " " } });
    expect(bad.status).toBe(400);
  });
});

describe("API du manifeste", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);
  let shots: string;
  let mediaId: string;

  beforeEach(async () => {
    shots = mkdtempSync(join(tmpdir(), "lr-shots-"));
    writeFileSync(join(shots, "a.png"), PNG);
    await call("POST", `${P}/reviews`, { base: "main", head: "feat", author: { name: "codex", agent: true } });
    const { version } = reviews.describe(1, { name: "codex", agent: true }, {
      version: 1,
      review: "code",
      summary: "Change la ligne 3.",
      media: [{ id: "shot", title: "Capture", after: "a.png" }],
      components: [{ id: "core", name: "Cœur", status: "modified", files: ["*.ts"] }],
      symbols: [{ path: "a.ts", name: "trois", line: 3 }],
    }, shots);
    mediaId = version.data.media![0]!.after!;
  });
  afterEach(() => rmSync(shots, { recursive: true, force: true }));

  it("renvoie le manifeste dans la vue", async () => {
    const view = await (await call("GET", `${P}/reviews/1`)).json();
    expect(view.manifest).toMatchObject({
      current: { n: 1, revision: 1, author: { name: "codex" }, data: { summary: "Change la ligne 3." } },
      versions: 1,
      behind: 0,
      changedComponents: [],
      symbols: [{ path: "a.ts", start: 3, end: 3, outdated: false, tests: [] }],
    });
    expect(view.review.manifests).toBeUndefined();
    expect(view.summary.architecture).toEqual({ state: "none", by: [] });
  });

  it("sert les médias avec leur type, nosniff et les requêtes partielles", async () => {
    const res = await call("GET", `${P}/reviews/1/media/${mediaId}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);

    const part = await call("GET", `${P}/reviews/1/media/${mediaId}`, undefined, { range: "bytes=8-11" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 8-11/${PNG.length}`);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(PNG.subarray(8, 12));
  });

  it("refuse les identifiants de média mal formés ou inconnus", async () => {
    for (const bad of ["..%2F..%2Freviews%2F1.json", "a.png", `${mediaId}.svg`, mediaId.replace(".png", ".svg"), "ABCDEF012345.png"]) {
      const r = await call("GET", `${P}/reviews/1/media/${bad}`);
      expect(r.status, bad).toBe(400);
      expect(r.headers.get("content-type")).toContain("application/json");
    }
    expect((await call("GET", `${P}/reviews/1/media/000000000000.png`)).status).toBe(404);
    expect((await call("GET", `${P}/reviews/9/media/${mediaId}`)).status).toBe(404);
    expect((await call("GET", `${P}/reviews/1/media/../../../a.ts`)).status).toBe(404);
  });

  it("crée un fil ciblé et envoie une revue d'architecture", async () => {
    const t = await call("POST", `${P}/reviews/1/threads`, { target: { type: "component", id: "core" }, kind: "question", body: "Pourquoi ici ?" });
    expect(t.status).toBe(200);
    expect(await t.json()).toMatchObject({ id: 1, path: "", start: 0, target: { type: "component", id: "core" } });
    expect((await call("POST", `${P}/reviews/1/threads`, { target: { type: "component", id: "nope" }, body: "x" })).status).toBe(404);
    expect((await call("POST", `${P}/reviews/1/threads`, { target: { type: "file" }, body: "x" })).status).toBe(400);

    const prev = await (await call("POST", `${P}/reviews/1/preview`, { scope: "architecture" })).json();
    expect(prev.markdown).toContain("# Revue d'architecture #1");
    expect(prev.markdown).toContain("## Architecture\n\n### T1 · Composant « Cœur » · Question");
    const round = await (await call("POST", `${P}/reviews/1/submit`, { verdict: "approve", scope: "architecture" })).json();
    expect(round).toMatchObject({ scope: "architecture", verdict: "approve" });
    const view = await (await call("GET", `${P}/reviews/1`)).json();
    expect(view.summary).toMatchObject({ architecture: { state: "approved", by: ["Humain Test"] }, readyForPr: false });
    expect(view.threads[0].pos).toMatchObject({ missing: false });
    expect((await call("POST", `${P}/reviews/1/submit`, { scope: "x", body: "y" })).status).toBe(400);
  });
});

describe("API des projets", () => {
  it("liste les projets avec leurs compteurs", async () => {
    await call("POST", `${P}/reviews`, { base: "main", head: "feat" });
    const list = await (await call("GET", "/api/projects")).json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: pid, missing: false, branch: "feat", open: 1, needsHuman: 0, ready: 0 });
  });

  it("ajoute un dépôt depuis un sous-dossier, sans doublon, et refuse le reste", async () => {
    const other = makeRepo();
    try {
      other.write("x.txt", "x\n");
      other.commit("init");
      mkdirSync(join(other.dir, "sub"));
      const added = await (await call("POST", "/api/projects", { path: join(other.dir, "sub") })).json();
      expect(added.existing).toBe(false);
      expect(added.project.name).toBe(other.dir.split(/[\\/]/).pop());
      const again = await (await call("POST", "/api/projects", { path: other.dir })).json();
      expect(again).toMatchObject({ existing: true, project: { id: added.project.id } });

      const notRepo = await call("POST", "/api/projects", { path: tmpdir() });
      expect(notRepo.status).toBe(400);
      expect((await notRepo.json()).error).toContain("n'est pas un dépôt git");
      expect((await call("POST", "/api/projects", { path: join(tmpdir(), "nope-lr-404") })).status).toBe(404);

      expect((await call("DELETE", `/api/projects/${added.project.id}`)).status).toBe(200);
      expect(await (await call("GET", "/api/projects")).json()).toHaveLength(1);
    } finally {
      other.cleanup();
    }
  });

  it("parcourt les dossiers et repère les dépôts", async () => {
    // Un dossier à lui : le résultat ne dépend pas du contenu du dossier temporaire du système.
    const root = mkdtempSync(join(tmpdir(), "lr-browse-"));
    // Les dossiers temporaires des tests vivent dans celui de l'exécution (tests/global-setup.ts).
    expect(basename(tmpdir())).toMatch(/^lr-tests-/);
    try {
      for (const d of ["b-plain", "a-plain", "z-repo/.git", ".cache", "node_modules"]) mkdirSync(join(root, d), { recursive: true });
      writeFileSync(join(root, "fichier.txt"), "x");
      const listing = await (await call("GET", `/api/fs?path=${encodeURIComponent(root)}`)).json();
      expect(listing.dirs.map((d: { name: string; repo: boolean }) => [d.name, d.repo])).toEqual([
        ["z-repo", true],
        ["a-plain", false],
        ["b-plain", false],
      ]);
      expect(listing.hidden).toBe(0);
      expect(listing.repo).toBe(false);
      expect(listing.parent).toBeTruthy();
      expect(listing.roots.length).toBeGreaterThan(0);
      const inside = await (await call("GET", `/api/fs?path=${encodeURIComponent(repo.dir)}`)).json();
      expect(inside.repo).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("trie avant de couper un gros dossier, et dit combien de dossiers manquent", () => {
    const root = mkdtempSync(join(tmpdir(), "lr-browse-"));
    try {
      for (const d of ["a", "b", "c", "d", "zz-repo/.git"]) mkdirSync(join(root, d), { recursive: true });
      const listing = browse(root, 3);
      // Le dépôt, dernier par ordre alphabétique, reste en tête malgré la coupe.
      expect(listing.dirs.map((d) => d.name)).toEqual(["zz-repo", "a", "b"]);
      expect(listing.hidden).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
