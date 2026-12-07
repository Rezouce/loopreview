import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Evals } from "../src/core/evals.ts";
import * as g from "../src/core/git.ts";
import { embedJson, fileLink, inlineImages, pageHTML, readPageData, writePage } from "../src/core/page.ts";
import { decodePageData } from "../web/data.ts";
import { fakeResult, featureRepo, MANIFEST, type Repo } from "./helpers.ts";

let repo: Repo;
afterEach(() => repo?.cleanup());

const data = (intent: string) =>
  ({
    project: "app",
    writtenAt: "",
    view: { evaluation: { id: 1, head: "feature", base: "main", intent, agents: [] }, files: [], commits: [], earlier: [] },
  }) as never;

describe("the page of an evaluation", () => {
  it("embeds the evaluation so that nothing in it can close its script element", () => {
    const intent = "</script><script>alert(1)</script>";
    for (const compress of [true, false]) {
      const html = pageHTML(data(intent), { js: "const a = '</script>';", css: "body{}" }, compress);
      expect(html.match(/<\/script>/g)).toHaveLength(2);
      expect(html).toContain("const a = '<\\/script>';");
      expect(readPageData(html).view.evaluation.intent).toBe(intent);
    }
    expect(JSON.parse(embedJson({ s: "a" + String.fromCharCode(0x2028) + "b" })).s).toBe("a" + String.fromCharCode(0x2028) + "b");
  });

  it("holds the evaluation gzipped, so that a large diff fits a harness preview", () => {
    const big = data("x".repeat(400_000));
    expect(pageHTML(big, { js: "", css: "" }).length).toBeLessThan(20_000);
    expect(pageHTML(big, { js: "", css: "" }, false).length).toBeGreaterThan(400_000);
  });

  it("is read back by the page script as it was written, gzipped or not", async () => {
    for (const compress of [true, false]) {
      const html = pageHTML(data("Double f. </script> é"), { js: "", css: "" }, compress);
      const [, type, text] = /<script id="lr-data" type="([^"]+)">(.*?)<\/script>/s.exec(html)!;
      expect((await decodePageData(type!, text!)).view.evaluation.intent).toBe("Double f. </script> é");
    }
  });

  it("carries its logo, so that it needs no file next to it", () => {
    const html = pageHTML(data(""), { js: "", css: ".logo { background: url(icon.svg) }", icon: "<svg/>" });
    expect(html).not.toContain("url(icon.svg)");
    expect(html.match(/data:image\/svg\+xml;base64,/g)).toHaveLength(2);
  });

  it("says how to build the UI when it is missing", () => {
    expect(pageHTML(data(""), null)).toContain("npm run build");
  });

  it("is written next to the evaluation's data, whose files it links relatively", () => {
    repo = featureRepo();
    repo.write("shot.png", "png");
    const evals = new Evals(repo.dir);
    const e = evals.prepare({ base: "main", head: "feature", createdBy: "me", manifestDir: repo.dir, manifest: { ...MANIFEST, media: [{ id: "s", title: "Shot", after: "shot.png" }] } }).evaluation;
    const file = writePage(evals, e.id, { js: "", css: "" });
    expect(file).toBe(evals.pageFile(e.id));
    expect(existsSync(join(evals.filesDir(e.id), "shot.png"))).toBe(true);
    const page = readPageData(readFileSync(file, "utf8"));
    expect(JSON.stringify(page.view.evaluation.manifest)).toContain('"after":"shot.png"');
    // The screenshot is inlined too: a harness preview cannot load files/.
    expect(page.images).toEqual({ "shot.png": `data:image/png;base64,${Buffer.from("png").toString("base64")}` });
  });

  it("inlines Acceptance's screenshots first, then the request's, as many as the budget takes, and no video", () => {
    const dir = mkdtempSync(join(tmpdir(), "lr-files-"));
    for (const [name, size] of [["a.png", 30], ["b.jpg", 30], ["c.mp4", 3], ["d.webp", 600], ["r.png", 30]] as const) writeFileSync(join(dir, name), "x".repeat(size));
    const m = {
      ...MANIFEST,
      intent: { request: "Double f.", link: null, media: "shown", why: "Callers need it.", context: "" },
      media: [
        { id: "other", title: "Other", caption: "", before: "a.png", after: null },
        { id: "shown", title: "Shown", caption: "", before: "b.jpg", after: "c.mp4" },
        { id: "big", title: "Big", caption: "", before: null, after: "d.webp" },
      ],
    } as never;
    // 30 bytes are 40 in base64, plus the data URL's head: room for one screenshot only, Acceptance's.
    expect(Object.keys(inlineImages(m, dir, 100, ["r.png"]))).toEqual(["r.png"]);
    expect(Object.keys(inlineImages(m, dir, 150, ["r.png"]))).toEqual(["r.png", "b.jpg"]);
    expect(Object.keys(inlineImages(m, dir, 200))).toEqual(["b.jpg", "a.png"]);
    expect(inlineImages(m, dir, 200)["b.jpg"]).toMatch(/^data:image\/jpeg;base64,/);
    expect(inlineImages(null, dir)).toEqual({});
    rmSync(dir, { recursive: true, force: true });
  });

  it("fits the request's two images that exceed the old fixed budget", () => {
    repo = featureRepo();
    for (const name of ["before.png", "after.png"]) writeFileSync(join(repo.dir, name), randomBytes(130 * 1024));
    const evals = new Evals(repo.dir);
    const manifest = {
      ...MANIFEST,
      intent: { request: "Double f.", why: "Callers need it.", media: "s" },
      media: [{ id: "s", title: "Shot", before: "before.png", after: "after.png" }],
    };
    const e = evals.prepare({ base: "main", head: "feature", createdBy: "me", manifest }).evaluation;
    const html = readFileSync(writePage(evals, e.id, { js: "", css: "" }), "utf8");
    expect(Buffer.byteLength(html)).toBeLessThan(512 * 1024);
    expect(Object.keys(readPageData(html).images ?? {})).toEqual(["before.png", "after.png"]);
  });

  it("republishes when a newer result arrived after it read the evaluation", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.prepare({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST, agents: [{ runner: "codex", criteria: ["bugs"] }] }).evaluation;
    const [reviewer] = evals.brief(e.id, () => "");
    const view = evals.view.bind(evals);
    vi.spyOn(evals, "view").mockImplementationOnce((id) => {
      const stale = view(id);
      evals.submit(id, reviewer!.agent, JSON.stringify(fakeResult(readFileSync(reviewer!.prompt, "utf8"), ["bugs"])));
      writePage(new Evals(repo.dir), id, { js: "", css: "" });
      return stale;
    });
    const html = readFileSync(writePage(evals, e.id, { js: "", css: "" }), "utf8");
    expect(readPageData(html).view.evaluation.agents[0]?.status).toBe("done");
  });

  it("is linked with a file URL", () => {
    expect(fileLink("C:\\Users\\me\\a b\\index.html")).toBe("file:///C:/Users/me/a%20b/index.html");
    expect(fileLink("/home/me/index.html")).toBe("file:///home/me/index.html");
  });
});

describe("what an evaluation reads from the disk", () => {
  it("refuses a manifest file outside the repository and the manifest's folder", () => {
    repo = featureRepo();
    const outside = mkdtempSync(join(tmpdir(), "lr-outside-"));
    writeFileSync(join(outside, "secret.txt"), "secret");
    const evals = new Evals(repo.dir);
    const create = (path: string) => () =>
      evals.prepare({ base: "main", head: "feature", createdBy: "me", manifestDir: repo.dir, manifest: { ...MANIFEST, files: [{ path }] } }).evaluation;
    expect(create(join(outside, "secret.txt"))).toThrow(/only attach files of the repository or of its own folder/);
    expect(create("../secret.txt")).toThrow(/only attach files/);
    symlinkSync(outside, join(repo.dir, "linked"), process.platform === "win32" ? "junction" : "dir");
    expect(create("linked/secret.txt")).toThrow(/only attach files/);
    rmSync(outside, { recursive: true, force: true });
  });

  it("checks out over a folder a crash left behind", () => {
    repo = featureRepo();
    const dir = join(tmpdir(), `lr-left-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "stale.txt"), "x");
    g.addWorktree(repo.dir, dir, repo.git("rev-parse", "feature").trim());
    expect(existsSync(join(dir, "src", "a.ts"))).toBe(true);
    expect(existsSync(join(dir, "stale.txt"))).toBe(false);
    g.removeWorktree(repo.dir, dir);
  });
});
