import { describe, expect, it } from "vitest";
import { prBody } from "../src/core/agents.ts";
import { codeSpans, cutSummary, dropAsides, pointTitle, splitSentences, SUMMARY_MAX, summaryLead, TITLE_MAX, unlink } from "../src/core/lead.ts";
import { summaryIssues, validateManifest } from "../src/core/manifest.ts";
import type { Review, ReviewSummary } from "../src/core/model.ts";

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i % 10}`).join(" ");

describe("the summary of a manifest", () => {
  const errors = (m: object, env = {}) => validateManifest({ version: 1, review: "code", ...m }, env).errors;

  it("accepts a short summary in words", () => {
    const m = { summary: "Threads now show as one list, most urgent first." };
    expect(validateManifest({ version: 1, review: "code", ...m })).toEqual({ manifest: { version: 1, review: "code", ...m }, errors: [] });
  });

  it("refuses a summary longer than the limit, and says to put how it is built in the components", () => {
    const e = errors({ summary: "x".repeat(SUMMARY_MAX + 1) });
    expect(e).toEqual([{ path: "summary", message: expect.stringContaining(`expected at most ${SUMMARY_MAX} characters (got ${SUMMARY_MAX + 1})`) }]);
    expect(e[0]!.message).toContain("put how it is built in the components' changes");
    expect(e[0]!.message).not.toContain("details");
    expect(errors({ summary: ` ${"x".repeat(SUMMARY_MAX)}\n` })).toEqual([]);
  });

  it("refuses code, file paths and commits in the summary, naming what it found", () => {
    expect(summaryIssues("The list is rendered by `threadListHTML`.")).toEqual([expect.stringMatching(/^no code in the summary \(found `threadListHTML`\)/)]);
    expect(summaryIssues("Before:\n```\nx\n```")).toEqual([expect.stringContaining("found a code block")]);
    expect(summaryIssues("The scroll fix lives in web/scroll.ts.")).toEqual([expect.stringContaining("no file path in the summary (found web/scroll.ts)")]);
    expect(summaryIssues("It also carries 3f771a4 from the base.")).toEqual([
      "no commit in the summary (found 3f771a4): say what it changes for the user, and mention a commit inherited from another branch in the review's description or the publication's message",
    ]);
  });

  it("refuses a summary of more than 2 sentences, without counting dots in numbers, file names or abbreviations", () => {
    expect(summaryIssues("Exports the list. Opens it in a new tab! Is it fast? Yes.")).toEqual([
      expect.stringMatching(/^expected at most 2 sentences \(got 4\): say what changes for the user, and put how it is built in the components' changes$/),
    ]);
    expect(summaryIssues("Exports the list.\n\nOpens it.\n\nCloses it.")).toEqual([expect.stringContaining("got 3")]);
    // A list item or a line with no full stop is one sentence too.
    expect(summaryIssues("The export:\n- adds CSV\n- adds JSON\n- opens a tab")).toEqual([expect.stringContaining("got 4")]);
    expect(summaryIssues("Exports the list\nOpens it\nCloses it")).toEqual([expect.stringContaining("got 3")]);
    expect(summaryIssues("The export:\n- adds CSV")).toEqual([]);
    // A sentence wrapped by hand is still one: the next line is indented or starts in lowercase.
    expect(
      summaryIssues(
        "Agents approving is no longer enough: the PR now waits for your\napproval, unless you switch on auto-approve. An agent woken up late\nabout something already handled is now told that nothing changed.",
      ),
    ).toEqual([]);
    expect(summaryIssues("The export:\n- adds CSV and\n  JSON")).toEqual([]);
    expect(summaryIssues("The export:\n- adds CSV and\n  JSON\n- opens a tab")).toEqual([expect.stringContaining("got 3")]);
    expect(summaryIssues("Exports the list as CSV in about\n2 seconds instead of 10. It opens in a\n(new) tab.")).toEqual([]);
    // A nested item counts, at any depth.
    expect(summaryIssues("The export:\n- formats:\n    - CSV\n    - JSON\n\t- XML")).toEqual([expect.stringContaining("got 5")]);
    for (const s of [
      "Agents approving is no longer enough: the PR now waits for your approval, unless you switch on auto-approve. An agent woken up late about something already handled is now told that nothing changed.",
      "Version 2.5 reads the package-lock.json of a branch, e.g. a lockfile bump. It shows 1.5 times more rows, i.e. every change.",
      "Exports the list",
    ]) {
      expect(summaryIssues(s), s).toEqual([]);
    }
  });

  it("refuses an lr command in the summary, naming it", () => {
    expect(summaryIssues("Run lr publish twice and the page updates.")).toEqual([expect.stringMatching(/^no lr command in the summary \(found lr publish\): describe the effect for the user/)]);
    expect(summaryIssues("The page updates (lr start-reviewing).")).toEqual([expect.stringContaining("found lr start-reviewing")]);
    expect(summaryIssues("The page updates as the URL changes.")).toEqual([]);
  });

  it("lets plain words through: slashes without an extension, file names alone, numbers and hex-looking words", () => {
    for (const s of [
      "Pick Auto, Unified or Side by side (v2/v3 lockfiles), and/or hide it.",
      "A package-lock.json shows its version changes.",
      "Side by side from 1000px, in 2026, for deadbeef cases.",
      "See https://example.com/docs/page.html for the guide.",
    ]) {
      expect(summaryIssues(s), s).toEqual([]);
    }
  });

  it("gives every issue of the summary its own error at the summary path", () => {
    const e = errors({ summary: `${words(60)} \`x\` in src/a.ts at 3f771a4` });
    expect(e.map((x) => x.path)).toEqual(["summary", "summary", "summary", "summary"]);
  });

  it("refuses the retired details, and points at the components", () => {
    const retired = [{ path: "details", message: "details is retired: put how it is built in the components' changes, and leave details out" }];
    expect(errors({ summary: "Adds the export.", details: "Built with a stream." })).toEqual(retired);
    expect(errors({ details: "  " })).toEqual(retired);
  });

  it("reads a stored summary of any length, and stored details: the rules are for what is published", () => {
    expect(errors({ summary: `${"x".repeat(2000)} \`code\`` }, { summaryRules: false })).toEqual([]);
    expect(errors({ summary: "Adds the export.", details: "Built with a stream." }, { summaryRules: false })).toEqual([]);
    expect(errors({ details: 3 }, { summaryRules: false })).toEqual([{ path: "details", message: "expected a string (got: 3)" }]);
  });
});

describe("splitting sentences", () => {
  it("splits at the end of a sentence, not inside code, parentheses, file names or abbreviations", () => {
    expect(splitSentences("One (a. B). Two `x. Y` here! lr refuses, e.g. Three. Uses web/scroll.ts. 4 more?")).toEqual([
      "One (a. B).",
      "Two `x. Y` here!",
      "lr refuses, e.g. Three.",
      "Uses web/scroll.ts.",
      "4 more?",
    ]);
    expect(splitSentences('It says "done." Then it stops.')).toEqual(['It says "done."', "Then it stops."]);
  });

  it("drops the asides of a sentence, outside code", () => {
    expect(dropAsides("A lockfile (composer.lock, yarn.lock) shows a table (major, minor), riskiest first.")).toBe("A lockfile shows a table, riskiest first.");
    expect(dropAsides("Run `f(x)` (once).")).toBe("Run `f(x)`.");
  });
});

describe("cutting an older summary into a lead and the rest", () => {
  it("keeps a short summary whole, with nothing to fold", () => {
    expect(cutSummary("Adds the CSV export.\n\nIt has a header row.")).toEqual({ lead: "Adds the CSV export.\n\nIt has a header row.", rest: "" });
    expect(cutSummary("  \r\n")).toEqual({ lead: "", rest: "" });
  });

  it("leads with the first paragraph when it fits", () => {
    const first = "In the Code tab, the attention points of the manifest now show where their code is.";
    const rest = `- **By component**: ${words(30)}\n- **By file**: ${words(20)}\n\nThe lookup is a pure module.`;
    expect(cutSummary(`${first}\n\n${rest}`)).toEqual({ lead: first, rest: rest });
  });

  it("leads with the first sentences of a long paragraph, as many as fit", () => {
    const s1 = "In the Activity tab, threads are now one compact list sorted by urgency.";
    const s2 = "Resolved threads fold.";
    const s3 = `Each row shows ${words(50)}.`;
    expect(cutSummary(`${s1} ${s2} ${s3}\n\nThe branch also carries two commits.`)).toEqual({ lead: `${s1} ${s2}`, rest: `${s3}\n\nThe branch also carries two commits.` });
  });

  it("keeps the first sentence when it alone is too long, without its asides, and folds it whole", () => {
    const s1 = `In the Code tab, a known lockfile (${words(50)}) shows a table of the version changes.`;
    const text = `${s1} Patch updates fold.`;
    expect(cutSummary(text)).toEqual({ lead: "In the Code tab, a known lockfile shows a table of the version changes.", rest: text });
  });

  it("leads a list with its intro and the labels of its items, and folds the list", () => {
    const list = `- **Tooltips on domain words**: ${words(30)}\n- **Welcome card**: ${words(30)}`;
    expect(cutSummary(`On the review page:\n\n${list}\n\nThat is all.`)).toEqual({
      lead: "On the review page:\n\n- Tooltips on domain words\n- Welcome card",
      rest: `${list}\n\nThat is all.`,
    });
    // The same with the list right under its intro, and items without a label.
    expect(cutSummary(`Changes:\n- First change. ${words(40)}\n- Second change. ${words(40)}`)).toEqual({
      lead: "Changes:\n\n- First change\n- Second change",
      rest: `- First change. ${words(40)}\n- Second change. ${words(40)}`,
    });
  });

  it("cuts a long intro right above its list like a paragraph, and folds the rest of it with the list", () => {
    const s1 = "In the Code tab, attention points now show where their code is.";
    const s2 = `They show ${words(60)}.`;
    expect(cutSummary(`${s1} ${s2}\n- one\n- two\n\nEnd.`)).toEqual({ lead: s1, rest: `${s2}\n\n- one\n- two\n\nEnd.` });
    expect(cutSummary(`${s1} ${s2} These are:\n\n- one\n- two`)).toEqual({ lead: s1, rest: `${s2} These are:\n\n- one\n- two` });
  });

  it("leads with the intro alone when no item fits after it, and keeps the lead within the limit", () => {
    const intro = `${"x".repeat(280)}:`;
    const list = `- **${"Long label ".repeat(5).trim()}**: ${words(20)}\n- **Two**: ${words(20)}`;
    expect(cutSummary(`${intro}\n\n${list}`)).toEqual({ lead: intro, rest: list });
    const near = `${"x".repeat(250)}:`;
    const { lead } = cutSummary(`${near}\n\n- **Short**: ${words(20)}\n- **${"Long label ".repeat(5).trim()}**: ${words(20)}`);
    expect(lead).toBe(`${near}\n\n- Short\n- …`);
    expect(lead.length).toBeLessThanOrEqual(SUMMARY_MAX);
  });

  it("names only the items that fit, and says some were left out", () => {
    const items = Array.from({ length: 30 }, (_, i) => `- **Item number ${i}**: ${words(5)}`).join("\n");
    const { lead, rest } = cutSummary(items);
    expect(lead.startsWith("- Item number 0\n- Item number 1\n")).toBe(true);
    expect(lead.endsWith("\n- …")).toBe(true);
    expect(lead.length).toBeLessThanOrEqual(SUMMARY_MAX + 4);
    expect(rest).toBe(items);
  });
});

describe("the lead of the Subject card", () => {
  it("takes a short summary as written, and ignores the retired details", () => {
    const older = { summary: " Adds the export. ", details: "\nBuilt with a stream.\n" };
    expect(summaryLead(older)).toBe("Adds the export.");
  });

  it("cuts an older long summary to its lead, and has nothing without a manifest", () => {
    expect(summaryLead({ summary: `Adds the export. ${words(60)}.` })).toBe("Adds the export.");
    expect(summaryLead(null)).toBe("");
  });
});

describe("the title of an attention point", () => {
  it("is the first sentence without its period, and folds the rest of the text", () => {
    expect(pointTitle("Sessions move to var/share. Users are logged out once.\n\nSee the deploy notes.")).toEqual({
      title: "Sessions move to var/share",
      rest: "Users are logged out once.\n\nSee the deploy notes.",
    });
    expect(pointTitle("Not run on PHP 8.4.")).toEqual({ title: "Not run on PHP 8.4", rest: "" });
    expect(pointTitle("Pin Symfony to 7.3?")).toEqual({ title: "Pin Symfony to 7.3?", rest: "" });
    expect(pointTitle("  ")).toEqual({ title: "", rest: "" });
  });

  it("drops the asides of a first sentence too long, and folds the whole text so nothing is read out of its sentence", () => {
    const text = "The 1000px threshold for two readable columns is a judgement call (about 60 characters of 12px monospace per side plus gutters). At 1440px it shows unified.";
    expect(pointTitle(text)).toEqual({ title: "The 1000px threshold for two readable columns is a judgement call", rest: text });
  });

  it("cuts a sentence still too long at its last clause that fits, or else at a word, and says so with an ellipsis", () => {
    const fr = "Symfony 8.1.12 range par défaut les sessions dans var/share/<env>/sessions au lieu de var/cache/<env>/sessions : au premier déploiement, tous les utilisateurs sont déconnectés une fois.";
    expect(pointTitle(fr)).toEqual({ title: "Symfony 8.1.12 range par défaut les sessions dans var/share/<env>/sessions au lieu de var/cache/<env>/sessions…", rest: fr });
    const commas = "The fingerprint covers rounds, non-draft comments, thread statuses, participants' stops, the review state and relaunchedAt as well as the stored drafts.";
    expect(pointTitle(commas).title).toBe("The fingerprint covers rounds, non-draft comments, thread statuses, participants' stops…");
    const flat = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ") + ".";
    const t = pointTitle(flat).title;
    expect(t.endsWith("…")).toBe(true);
    expect(t.length).toBeLessThanOrEqual(TITLE_MAX + 1);
    expect(flat.startsWith(t.slice(0, -1))).toBe(true);
  });

  it("takes the title of an intro with a list from its first line, and folds the whole text", () => {
    const traps = "Two traps:\n- the cache key\n- the session path";
    expect(pointTitle(traps)).toEqual({ title: "Two traps:", rest: traps });
    const dotted = "Two traps:\n- The cache key.\n- The session path.";
    expect(pointTitle(dotted)).toEqual({ title: "Two traps:", rest: dotted });
    const numbered = "Not covered by tests\n1. the export\n2. the import";
    expect(pointTitle(numbered)).toEqual({ title: "Not covered by tests", rest: numbered });
  });

  it("shows a link by its text and never cuts inside a code span", () => {
    expect(pointTitle("Calls go through [the adapter](https://example.com/a). More.")).toEqual({ title: "Calls go through the adapter", rest: "More." });
    const long = `Calls to [the session store, the cache and the queue](https://example.com/very/long/path) now go through one adapter that ${"retries ".repeat(8)}on failure.`;
    const t = pointTitle(long).title;
    expect(t).not.toContain("[");
    expect(t).not.toContain("](");
    expect(t.startsWith("Calls to the session store, the cache and the queue now go through one adapter")).toBe(true);
    const code = `The call \`${"a ".repeat(70)}\` replaces the old loop and the old cache of the previous version in every module.`;
    const c = pointTitle(code).title;
    expect((c.match(/\`/g) ?? []).length % 2).toBe(0);
  });

  it("keeps code spans as written, and reads images and URLs with parentheses by their text", () => {
    expect(unlink("Run `[a](b)` and [x](y).")).toBe("Run `[a](b)` and x.");
    expect(unlink("Uses [x](https://e.com/a_(b)) here")).toBe("Uses x here");
    expect(unlink("See ![img](a.png) now")).toBe("See img now");
    expect(unlink("A ``code ` tick`` and [l](u)")).toBe("A ``code ` tick`` and l");
    // A double-backtick span holding a backtick is one span: the cut after it keeps its backticks.
    const dbl = "The call ``" + "a ".repeat(30) + "` b`` replaces " + "word ".repeat(20) + "end.";
    expect(pointTitle(dbl).title).toBe("The call ``" + "a ".repeat(30) + "` b`` replaces word word word word word word…");
  });

  it("finds code spans in one pass, an unclosed run being plain text", () => {
    expect(codeSpans("a `b` c ``d ` e`` f")).toEqual([[2, 5], [8, 17]]);
    expect(codeSpans("an `unclosed run")).toEqual([]);
    // A long run of unclosed openers stays fast: the title is cut in the browser on every render.
    const evil = "`" + "``a".repeat(2000);
    const t0 = Date.now();
    pointTitle(evil);
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it("splits sentences and drops asides by the same code spans", () => {
    expect(splitSentences("Uses ``a`b`` and [l](u). More.")).toEqual(["Uses ``a`b`` and [l](u).", "More."]);
    expect(splitSentences("A lone ` tick. More.")).toEqual(["A lone ` tick.", "More."]);
    expect(dropAsides("Keeps ``(a`b)`` here (not this).")).toBe("Keeps ``(a`b)`` here.");
    // A cut inside a double-backtick span holding a backtick leaves no stray backtick.
    const t = pointTitle("The call ``" + "a ".repeat(70) + "` b`` replaces it.").title;
    expect(t).not.toContain("`");
  });

  it("leaves a list mark out of the title, and folds a list whole", () => {
    expect(pointTitle("- Two traps found here.\n- The second one.")).toEqual({ title: "Two traps found here", rest: "- Two traps found here.\n- The second one." });
    expect(pointTitle("A sentence with e.g. an abbreviation stays whole. Then more.").title).toBe("A sentence with e.g. an abbreviation stays whole");
  });
});

describe("the PR body", () => {
  const summary = { round: 1, counts: { resolved: 0 }, approvedBy: [] } as unknown as ReviewSummary;
  const review = (data: object) => ({ description: "Why.", manifests: [{ data: { version: 1, ...data } }] }) as unknown as Review;

  it("leaves the retired details of an older manifest out", () => {
    const body = prBody(review({ summary: "Adds the export.", details: "Built with a stream." }), summary);
    expect(body).toMatch(/^Why\.\n\nAdds the export\.\n\n---/);
    expect(body).not.toContain("How it's built");
    expect(body).not.toContain("Built with a stream");
  });
});
