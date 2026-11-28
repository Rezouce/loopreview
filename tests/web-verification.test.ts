import { describe, expect, it } from "vitest";
import type { Actor, FileView, ManifestView, Round, ThreadTarget, ThreadView } from "../src/core/model.ts";
import { esc } from "../web/util.ts";
import { summaryHTML, type SummaryView } from "../web/summary.ts";
import { missingProofText, proofBadges, VCHECKS_FOLD, verificationHTML, verificationModel, type VerificationView } from "../web/verification.ts";

const human: Actor = { name: "alice", agent: false };
const owner: Actor = { name: "codex", agent: true, pid: "ownerpid00" };
const rev: Actor = { name: "works-2", agent: true, pid: "revpid0001" };

const media = [{ id: "your-turn", title: "History tab once only your approval is missing", before: "0123456789ab.png", after: "ba9876543210.png" }];
const test = {
  id: "late-wakeup",
  kind: "test" as const,
  title: "A second `lr resume` with no change says nothing new",
  test: { path: "tests/turn.test.ts", name: "late wakeup says nothing new" },
  base: { result: "fail" as const, output: 'Expected "nothing new"\nReceived "Rounds received: …"' },
  head: { result: "pass" as const, output: "1 passed (12 ms)" },
};
const checks = [
  { name: "typecheck", result: "pass" as const, command: "npm run typecheck" },
  { name: "build", result: "pass" as const },
  { name: "tests", result: "pass" as const, summary: "604 tests", output: "Tests 604 passed" },
];

const manifest = (data: Partial<ManifestView["current"]["data"]>): ManifestView => ({
  current: { n: 1, uid: "mmmmmmmmmm", revision: 6, at: "2026-11-20T10:00:00Z", author: owner, data: { version: 1, ...data } },
  versions: 1,
  behind: 0,
  newFiles: [],
  symbols: [],
  changedComponents: [],
});

const file = (path: string) => ({ path, viewed: false, status: "modified", additions: 1, deletions: 1 }) as FileView;

function view(o: { manifest?: ManifestView | null; files?: string[]; rounds?: Partial<Round>[]; threads?: Partial<ThreadView>[]; me?: Actor } = {}): VerificationView & SummaryView {
  return {
    me: o.me ?? human,
    review: {
      id: 1,
      uid: "rrrrrrrrrr",
      title: "Late wakeups",
      description: "",
      base: "main",
      head: "t3/late",
      author: owner,
      state: "open",
      participants: [
        { pid: owner.pid!, name: owner.name, role: "owner" },
        { pid: rev.pid!, name: rev.name, role: "reviewer" },
      ],
      rounds: (o.rounds ?? []) as Round[],
      revisions: [],
    } as unknown as SummaryView["review"],
    summary: { revision: 6, needsHuman: null, readyForPr: false } as SummaryView["summary"],
    files: (o.files ?? []).map(file),
    threads: (o.threads ?? []) as ThreadView[],
    commits: [],
    drafts: 0,
    manifest: o.manifest === undefined ? manifest({ media, proofs: [{ id: "turn", kind: "media", title: "Your turn banner", media: "your-turn" }, test], checks }) : o.manifest,
    codeGroups: null,
  };
}

const ctx = (v: VerificationView, folds: Record<string, boolean> = {}) => {
  const seen: string[] = [];
  return { view: v, block: (t: ThreadTarget) => (seen.push(JSON.stringify(t)), ""), mediaUrl: (m: string) => `/m/${m}`, folds, seen };
};

describe("UI: Verification block", () => {
  it("shows the proofs first, each with its badges and a Comment button, then the project checks on one line", () => {
    const c = ctx(view({ files: ["web/summary.ts"] }));
    const html = verificationHTML(c);
    expect(html).toContain("<h2>Verification <span class=\"c\">2</span></h2>");
    expect(html.indexOf("Your turn banner")).toBeLessThan(html.indexOf("late wakeup says nothing new"));
    expect(html.indexOf("late wakeup says nothing new")).toBeLessThan(html.indexOf("vchecks"));
    // The before/after comparator of the media item, inside the block.
    expect(html).toContain('data-mbody="your-turn"');
    // The test, red on the base and green on the branch.
    expect(html).toContain("tests/turn.test.ts</span> › “late wakeup says nothing new”");
    expect(html).toContain('<div class="vrun fail"><div class="vrh">✗ main · fails</div><pre class="vout">Expected &quot;nothing new&quot;\nReceived');
    expect(html).toContain('<div class="vrun pass"><div class="vrh">✓ this branch · passes</div>');
    expect(html).toContain("<code>lr resume</code>");
    expect(html.match(/data-act="t-comment"/g)).toHaveLength(2);
    // The media proof also shows the threads opened on its screenshot before it became a proof.
    expect(c.seen).toEqual([JSON.stringify({ type: "proof", id: "turn" }), JSON.stringify({ type: "media", id: "your-turn" }), JSON.stringify({ type: "proof", id: "late-wakeup" })]);
    expect(html.match(/not reproduced/g)).toHaveLength(2);
    expect(html).toContain("✓</i> typecheck");
    expect(html).toContain("✓</i> 604 tests");
    expect(html).toContain("project checks on revision 6");
    // A media proof shows the UI: no alert.
    expect(html).not.toContain("vwarn");
  });

  it("folds the checks' output until the viewer opens it", () => {
    expect(verificationHTML(ctx(view()))).not.toContain("Tests 604 passed");
    const open = verificationHTML(ctx(view(), { [VCHECKS_FOLD]: true }));
    expect(open).toContain("Tests 604 passed");
    expect(open).toContain("<code class=\"mono\">npm run typecheck</code>");
    expect(open).toContain("hide output");
  });

  it("says who reproduced a proof, who could not, and that a thread challenges it", () => {
    const ok = { id: "late-wakeup", title: test.title, result: "reproduced" as const };
    const v = view({
      rounds: [{ role: "reviewer", author: rev, revision: 6, reproduced: [ok] }],
      threads: [{ id: 7, target: { type: "proof", id: "late-wakeup" }, status: "open", draft: false }],
    });
    const m = verificationModel(v);
    const state = m.proofs.find((x) => x.proof.id === "late-wakeup")!.state;
    expect(proofBadges(state).map((b) => b.text)).toEqual(["✓ reproduced by works-2", "challenged · T7"]);
    expect(proofBadges({ reproducedBy: [], failedBy: [{ name: "checker", revision: 6, note: "red twice" }], challenged: [] })).toEqual([
      { text: "✗ not reproduced by checker", cls: "k-fix", title: "red twice" },
    ]);
    const html = verificationHTML(ctx(v));
    expect(html).toContain('data-act="jump" data-tid="7"');
  });

  it("alerts when the branch changes UI files without a media proof", () => {
    const v = view({ files: ["web/summary.ts", "src/core/x.ts"], manifest: manifest({ proofs: [test], checks }) });
    expect(verificationModel(v).uiWithoutMedia).toEqual(["web/summary.ts"]);
    const html = verificationHTML(ctx(v));
    expect(html).toContain(`⚠ ${missingProofText(false)}`);
    expect(missingProofText(false)).toBe("The branch changes the web UI but has no screenshot. Ask the owner for one.");
    expect(verificationHTML(ctx({ ...v, me: owner }))).toContain(esc(missingProofText(true)));
    // Even without a manifest.
    expect(verificationHTML(ctx(view({ files: ["web/a.css"], manifest: null })))).toContain("vwarn");
    // Not in an architecture review: there is no UI to show yet.
    expect(verificationHTML(ctx(view({ files: ["web/a.css"], manifest: manifest({ review: "architecture" }) })))).toBe("");
  });

  it("is absent with no proof, no check and nothing missing", () => {
    expect(verificationHTML(ctx(view({ files: ["src/a.ts"], manifest: manifest({}) })))).toBe("");
  });

  it("shows the media of a manifest written before proofs, with their threads on @media", () => {
    const c = ctx(view({ manifest: manifest({ media }), files: ["web/a.css"] }));
    const html = verificationHTML(c);
    expect(html).toContain('id="b-media-your-turn"');
    expect(html).toContain(media[0]!.title);
    expect(html).not.toContain("vwarn");
    expect(c.seen).toEqual([JSON.stringify({ type: "media", id: "your-turn" })]);
  });

  it("takes the place of the media card in the Summary", () => {
    const v = view();
    const html = summaryHTML({ view: v, block: () => "", missing: () => "", mediaUrl: (m) => `/m/${m}`, anchor: null, hasDiagrams: false });
    expect(html).toContain('id="b-verification"');
    expect(html).not.toContain("Screenshots and videos");
  });
});
