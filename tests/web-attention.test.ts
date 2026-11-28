import { describe, expect, it } from "vitest";
import type { FileView, Manifest, ManifestView, ThreadView } from "../src/core/model.ts";
import {
  attentionAtLines, attentionByFile, attentionByGroup, attentionHTML, attentionThreads, choicePickerHTML, pickState, pickToast, pointCommentBtn, typedOther, pointRefs, pointTitleHTML, threadState, undescribedFiles,
} from "../web/attention.ts";

const data: Manifest = {
  version: 1,
  review: "code",
  components: [
    { id: "deps", name: "Dependencies", status: "modified", files: ["composer.*", "config/**"] },
    { id: "domain", name: "Domain", status: "modified", files: ["src/**"] },
    { id: "docs", name: "Docs", status: "added", files: ["tasks/**"] },
  ],
  attention: [
    { level: "breaking", text: "Sessions move to var/share.", refs: ["config/reference.php"] },
    { level: "risk", text: "59 packages updated.", refs: ["deps", "composer.lock"] },
    { level: "unsure", text: "Not run on PHP 8.4.", refs: ["domain", "deps"] },
    { level: "unsure", text: "Nothing in the diff.", refs: ["gone.php", "nope"] },
    { level: "risk", text: "Symbol ref.", refs: ["src/a.php#A.run"] },
  ],
  symbols: [{ path: "src/a.php", name: "A.run", line: 3, endLine: 3, tests: [] }],
};

const mv = (over: Partial<ManifestView> = {}): ManifestView => ({
  current: { n: 1, uid: "mmmmmmmmmm", revision: 1, at: "2026-11-20T10:00:00Z", author: { name: "codex", agent: true }, data },
  versions: 1,
  behind: 0,
  newFiles: [],
  symbols: [{ path: "src/a.php", start: 3, end: 3, outdated: false, tests: [] }],
  changedComponents: [],
  ...over,
});

const paths = ["composer.json", "composer.lock", "config/reference.php", "src/a.php", "src/b.php", "docs/deploy.md"];
const files = paths.map((path) => ({ path }) as FileView);
const view = {
  codeGroups: [
    { id: "deps", files: ["composer.json", "composer.lock", "config/reference.php"] },
    { id: "domain", files: ["src/a.php", "src/b.php"] },
    { id: null, files: ["docs/deploy.md"] },
  ],
};

const thread = (id: number, index: number, over: Partial<ThreadView> = {}) =>
  ({ id, status: "open", draft: false, target: { type: "attention", index }, pos: { missing: false }, ...over }) as ThreadView;

describe("UI: attention points in the code", () => {
  it("resolves refs to components and diff files, symbols included, and drops what is not in the diff", () => {
    expect(pointRefs(data.attention![1]!, mv(), files)).toEqual({ components: ["deps"], paths: ["composer.lock"] });
    expect(pointRefs(data.attention![3]!, mv(), files)).toEqual({ components: [], paths: [] });
    expect(pointRefs(data.attention![4]!, mv(), files)).toEqual({ components: [], paths: ["src/a.php"] });
  });

  it("puts each point at the top of every component it references, directly or through a file, once each", () => {
    const by = attentionByGroup(mv(), view, files);
    expect(by.get("deps")).toEqual([0, 1, 2]);
    expect(by.get("domain")).toEqual([2, 4]);
    expect(by.has("docs")).toBe(false);
    expect(by.has(null)).toBe(false);
  });

  it("shows a point on a file outside the components in the Outside components section", () => {
    const m = mv({ current: { ...mv().current, data: { ...data, attention: [{ level: "risk", text: "Doc", refs: ["docs/deploy.md"] }] } } });
    expect(attentionByGroup(m, view, files).get(null)).toEqual([0]);
  });

  it("puts each point above every file it references, and a component alone above its first shown file", () => {
    const by = attentionByFile(mv(), view, files, paths);
    expect(by.get("config/reference.php")).toEqual([0]);
    expect(by.get("composer.lock")).toEqual([1]);
    expect(by.get("composer.json")).toEqual([2]);
    expect(by.get("src/a.php")).toEqual([2, 4]);
    expect(by.has("src/b.php")).toBe(false);
  });

  it("skips files that are not shown (filter, since my last round)", () => {
    const by = attentionByFile(mv(), view, files, ["composer.lock", "src/b.php"]);
    expect(by.get("composer.lock")).toEqual([1, 2]);
    expect(by.get("src/b.php")).toEqual([2]);
    expect(by.has("config/reference.php")).toBe(false);
  });

  it("keeps a point that names a component and one of its hidden files, above the first shown file of the component", () => {
    const by = attentionByFile(mv(), view, files, ["composer.json", "src/a.php"]);
    expect(by.get("composer.json")).toEqual([1, 2]);
  });

  it("works without code groups, from the components' patterns", () => {
    const by = attentionByFile(mv(), { codeGroups: null }, files, paths);
    expect(by.get("composer.json")).toEqual([2]);
  });

  it("lists the threads on a point, without those left missing by an edited point", () => {
    const threads = [thread(1, 0, { status: "resolved" }), thread(2, 1), thread(3, 0, { pos: { missing: true } as ThreadView["pos"] })];
    expect(attentionThreads(threads, 0).map((t) => t.id)).toEqual([1]);
  });

  it("labels a thread's state", () => {
    expect(threadState({ id: 1, status: "resolved", draft: false })).toEqual({ text: "resolved, T1", cls: "k-ok" });
    expect(threadState({ id: 2, status: "fixed", draft: false }).text).toBe("fixed, to verify, T2");
    expect(threadState({ id: 4, status: "open", draft: true }).text).toBe("draft, T4");
  });

  it("makes a point's title the toggle of its fold only when there is a fold", () => {
    expect(pointTitleHTML("Sessions move", null)).toBe('<div class="atitle"><span class="attl">Sessions move</span></div>');
    const t = pointTitleHTML("Sessions `move`", { act: "att-more", data: 'data-i="2"', open: false, controls: "acf-x-2" });
    expect(t).toContain('<button class="atitle" data-act="att-more" data-i="2" aria-expanded="false" title="Show more">');
    expect(t).toContain("<code>move</code>");
    // The fold exists only while open: aria-controls names it only then.
    expect(t).not.toContain("aria-controls");
    expect(pointTitleHTML("x", { act: "fold", data: "", open: true, controls: "c" })).toContain('aria-expanded="true" aria-controls="c"');
  });

  it("gives a point's comment button a label for screen readers that stays when the visible label is hidden", () => {
    const b = pointCommentBtn(1, "g:deps");
    expect(b).toContain('aria-label="Comment on point 2"');
    expect(b).toContain('data-at="g:deps"');
    expect(b).toContain('<span class="cbl">Comment</span>');
    expect(pointCommentBtn(0)).not.toContain("data-at");
  });

  it("places the points that cite a line or a symbol at that line", () => {
    const m = mv({
      current: {
        ...mv().current,
        data: {
          ...data,
          symbols: [{ path: "src/a.php", name: "A.run", line: 4, endLine: 9, tests: [] }],
          attention: [
            { level: "risk", text: "At a line.", refs: ["src/a.php:12", "deps"] },
            { kind: "decision", text: "At a symbol.", refs: ["src/a.php#A.run"] },
            { kind: "note", text: "A note stays out.", refs: ["src/a.php:12"] },
            { level: "risk", text: "A whole file.", refs: ["src/a.php"] },
          ],
        },
      },
      symbols: [{ path: "src/a.php", start: 5, end: 10, outdated: false, tests: [] }],
    });
    const lines = attentionAtLines(m, files);
    expect([...lines.get("src/a.php")!]).toEqual([
      [12, [0]],
      [5, [1]],
    ]);
    expect(lines.size).toBe(1);
  });

  it("marks the files that appeared since the manifest and that no component covers", () => {
    expect([...undescribedFiles(mv({ behind: 2, newFiles: ["docs/deploy.md", "src/b.php"] }), view)]).toEqual(["docs/deploy.md"]);
    expect(undescribedFiles(mv({ behind: 0, newFiles: ["docs/deploy.md"] }), view).size).toBe(0);
    expect(undescribedFiles(null, view).size).toBe(0);
    expect([...undescribedFiles(mv({ behind: 1, newFiles: ["docs/deploy.md"] }), { codeGroups: null })]).toEqual(["docs/deploy.md"]);
  });

  it("renders the points with a title, their level, threads, a comment button tied to the place, and a fold", () => {
    const long = mv({ current: { ...mv().current, data: { ...data, attention: [{ level: "breaking", text: "<b>x</b> sessions move. " + "y".repeat(200) }] } } });
    const html = attentionHTML([0], { manifest: long, threads: [thread(7, 0, { status: "resolved" })], open: new Set(), at: "g:deps", composer: () => "" });
    expect(html).toContain("lv-breaking");
    expect(html).toContain(">breaking<");
    expect(html).toContain('data-act="jump" data-tid="7"');
    expect(html).toContain("resolved, T7");
    expect(html).toContain('data-at="g:deps"');
    expect(html).toContain('<span class="attl">&lt;b&gt;x&lt;/b&gt; sessions move</span>');
    expect(html).toContain('aria-expanded="false" title="Show more"');
    expect(html).not.toContain("yyyy");
    expect(html).not.toContain("<b>x</b>");
    const open = attentionHTML([0], { manifest: long, threads: [], open: new Set([0]), at: "g:deps", composer: () => "<form>" });
    expect(open).toContain('aria-expanded="true" aria-controls="acf-g_deps-0"');
    expect(open).toContain('<div class="afold" id="acf-g_deps-0"><div class="desc">yyyy');
    expect(open).toContain("Show less");
    expect(open).toContain("<form>");
    expect(attentionHTML([9], { manifest: long, threads: [], open: new Set(), at: "x", composer: () => "" })).toBe("");
  });
});

describe("UI: kinds of attention point in the code", () => {
  const kinds: Manifest = {
    ...data,
    attention: [
      { kind: "note", text: "Other agents edit composer.json at the same time.", refs: ["composer.json", "deps"] },
      { kind: "decision", text: "Pin Symfony to 7.3?", options: ["7.3", "7.4"], choice: "7.3", refs: ["composer.json"] },
      { kind: "decision", level: "breaking", text: "Drop PHP 8.2?", refs: ["deps"] },
    ],
  };
  const m = mv({ current: { ...mv().current, data: kinds } });

  it("recalls decisions next to the code they cite, never an old owner's note", () => {
    expect(attentionByGroup(m, view, files).get("deps")).toEqual([1, 2]);
    expect(attentionByFile(m, view, files, paths).get("composer.json")).toEqual([1, 2]);
  });

  it("shows a decision with its pill, its level and the owner's choice, or that the human decides", () => {
    const html = attentionHTML([1, 2], { manifest: m, threads: [], open: new Set(), at: "g:deps", composer: () => "" });
    expect(html).toContain('class="att acode kd-decision" data-att="1"');
    expect(html).toContain('<span class="pill k-brand">decision</span><span class="pill">breaking</span>');
    expect(html).toContain('Owner\'s choice: <b>7.3</b> <span class="mut">(options: 7.3 · 7.4)</span>');
    expect(html).toContain("No choice from the owner: you decide.");
  });
});

describe("UI: a decision answered at its home", () => {
  it("marks the reviewers who agree with the owner's choice and keeps a free pick in Other", () => {
    const html = choicePickerHTML({ options: ["Agent", "User"], choice: "Agent" }, 3, { draft: "Nobody", sent: null, agreed: ["claude"], editable: false });
    expect(html).toContain('<span class="dtag">owner\'s choice · <span class="av s dav" title="claude: agrees with the choice">c</span></span>');
    // Not editable: the Other row is not clickable.
    expect(html).toContain('<div class="dopt2 dother sel" role="radio" aria-checked="true">');
    expect(html).toContain('value="Nobody"');
    expect(html).not.toContain('class="dopt2 sel"');
    expect(html).not.toContain("Choose");
    expect(html.match(/ disabled/g)).toHaveLength(3);
  });
  it("selects the pick the viewer sent once no draft changes it, and keeps a free text being typed", () => {
    const r = { options: ["Agent", "User"], choice: "Agent" };
    const sent = choicePickerHTML(r, 0, { draft: null, sent: "User", agreed: [], editable: true });
    expect(sent).toContain('<button class="dopt2 sel" role="radio" aria-checked="true" data-act="att-pick" data-i="0" data-o="1">');
    expect(sent).toContain("You sent this choice to the owner.");
    const free = choicePickerHTML(r, 0, { draft: null, sent: "Nobody", agreed: [], editable: true });
    // The whole Other row, its radio included, picks it: no Choose button.
    expect(free).toContain('<div class="dopt2 dother sel" data-act="att-other" data-i="0" role="radio" aria-checked="true">');
    expect(free).not.toContain("Choose");
    expect(free).toContain('value="Nobody"');
    // What the viewer is typing wins over the pick in "Other…", and a cleared field stays cleared.
    expect(choicePickerHTML(r, 0, { draft: "Nobody", sent: null, typed: "Nobody at all", agreed: [], editable: true })).toContain('value="Nobody at all"');
    expect(choicePickerHTML(r, 0, { draft: "Nobody", sent: null, typed: "", agreed: [], editable: true })).toContain('value=""');
    const typing = choicePickerHTML(r, 0, { draft: null, sent: null, typed: "Half typed", agreed: [], editable: true });
    expect(typing).toContain('value="Half typed"');
    expect(typing).toContain('<button class="dopt2 sel" role="radio" aria-checked="true" data-act="att-pick" data-i="0" data-o="0">');
  });

  it("keeps the text typed in Other with its point, not with its index", () => {
    const typed = new Map([[0, { point: "Who may switch it?", value: "Nobody" }], [1, { point: "Gone", value: "x" }]]);
    // Same point at index 0; index 1 now holds another point; index 5 no longer exists.
    expect(typedOther(typed, [{ text: "Who may switch it?" }, { text: "A new decision" }])).toEqual(new Map([[0, "Nobody"]]));
    expect(typedOther(new Map([[5, { point: "Far", value: "y" }]]), [])).toEqual(new Map());
  });

  it("says where a pick leaves the viewer", () => {
    expect(pickToast("create", false)).toBe("Choice saved: it goes to the owner with your next round");
    expect(pickToast("edit", true)).toBe("Choice saved: it goes to the owner with your next round");
    expect(pickToast("delete", false)).toBe("Back to the owner's choice");
    expect(pickToast("delete", true)).toBe("Back to the choice you sent");
  });

  it("lets only a human pick, on an open review", () => {
    const me = { name: "alice", agent: false };
    const review = { participants: [{ pid: "ownerpid00", name: "codex", role: "owner" as const }], state: "open" as const } as never;
    expect(pickState({ me, threads: [], review }, 0).editable).toBe(true);
    expect(pickState({ me: { name: "codex", agent: true, pid: "ownerpid00" }, threads: [], review }, 0).editable).toBe(false);
    expect(pickState({ me: { name: "claude", agent: true }, threads: [], review }, 0).editable).toBe(false);
    expect(pickState({ me, threads: [], review: { ...(review as object), state: "closed" } as never }, 0).editable).toBe(false);
  });
});
