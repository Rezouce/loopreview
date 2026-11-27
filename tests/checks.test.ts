import { describe, expect, it } from "vitest";
import { CHECK_TEXT_MAX, CHECKS_MAX, checkLine, parseChecks, readChecks } from "../src/core/checks.ts";
import { roundLead, ROUND_LEAD_MAX } from "../src/core/lead.ts";

describe("parseChecks", () => {
  it("accepts no checks and a valid list, with whitespace collapsed", () => {
    expect(parseChecks(undefined)).toEqual({ checks: [], issues: [] });
    expect(parseChecks([])).toEqual({ checks: [], issues: [] });
    expect(
      parseChecks([
        { how: "ran", what: "  npm test\n (12 tests) ", result: "all pass" },
        { how: "browser", what: "the export at 390px" },
        { how: "read", what: "src/csv.ts", result: "  " },
        { how: "measured", what: "export of 10,000 rows", result: "120 ms" },
      ]),
    ).toEqual({
      checks: [
        { how: "ran", what: "npm test (12 tests)", result: "all pass" },
        { how: "browser", what: "the export at 390px" },
        { how: "read", what: "src/csv.ts" },
        { how: "measured", what: "export of 10,000 rows", result: "120 ms" },
      ],
      issues: [],
    });
  });

  it("lists every error with its JSON path and keeps no check", () => {
    const r = parseChecks([
      { how: "tested", what: "x" },
      { what: "" },
      "ran the tests",
      { how: "ran", what: "x".repeat(CHECK_TEXT_MAX + 1), result: 3, extra: true },
    ]);
    expect(r.checks).toEqual([]);
    expect(r.issues.map((i) => i.path)).toEqual([
      "checks[0].how", "checks[1].how", "checks[1].what", "checks[2]", "checks[3].extra", "checks[3].what", "checks[3].result",
    ]);
    expect(r.issues[0]!.message).toBe(
      'expected one of: read (read the code or the docs), ran (ran a command, a script or the tests), browser (drove the UI in a browser), ' +
        'measured (measured time, memory or size) (got: "tested")',
    );
    expect(r.issues[5]!.message).toBe(`expected at most ${CHECK_TEXT_MAX} characters (got ${CHECK_TEXT_MAX + 1}): one line, the details go in body`);
    expect(r.issues[6]!.message).toBe("expected a string (got: 3)");
  });

  it("refuses something other than a list, and too many checks", () => {
    expect(parseChecks({ how: "ran", what: "x" }).issues).toEqual([{ path: "checks", message: expect.stringContaining("expected a list") }]);
    const many = Array.from({ length: CHECKS_MAX + 1 }, () => ({ how: "read", what: "x" }));
    expect(parseChecks(many).issues).toEqual([{ path: "checks", message: `expected at most ${CHECKS_MAX} checks (got ${CHECKS_MAX + 1}): group the small ones` }]);
  });
});

describe("readChecks", () => {
  it("drops the entries a snapshot holds that this machine cannot read", () => {
    expect(readChecks([{ how: "ran", what: "tests", result: "ok" }, { how: "guessed", what: "x" }, { how: "read" }, null, { how: "read", what: "diff", result: 2 }])).toEqual([
      { how: "ran", what: "tests", result: "ok" },
      { how: "read", what: "diff" },
    ]);
  });
});

describe("checkLine", () => {
  it("writes one markdown line, with the result when there is one", () => {
    expect(checkLine({ how: "browser", what: "the export", result: "downloads" })).toBe("- **browser**: the export → downloads");
    expect(checkLine({ how: "read", what: "the diff" })).toBe("- **read**: the diff");
  });
});

describe("roundLead", () => {
  it("keeps a short body whole", () => {
    expect(roundLead("  Ran the tests: all pass.  ")).toEqual({ lead: "Ran the tests: all pass.", more: false });
    expect(roundLead("")).toEqual({ lead: "", more: false });
  });

  it("leads with the first paragraph when it fits, and says there is more", () => {
    const body = "Read the whole diff and ran the suite (523 tests pass).\n\n" + "Details. ".repeat(40);
    expect(roundLead(body)).toEqual({ lead: "Read the whole diff and ran the suite (523 tests pass).", more: true });
  });

  it("leads with the first sentences that fit, never cutting inside a code span or after an abbreviation", () => {
    // From review #7 of this project: the lead says what was run.
    const body =
      "Reviewed the changes since revision 1 (49e6101, 74fbdab). Typecheck passes, the lockfile, versions and lockview tests pass (18), and the build succeeds. " +
      "In the UI, the kanbai composer.lock shows its table ('59 packages · 14 minor updates'). When both sides are unreadable the diff shows.";
    const r = roundLead(body);
    expect(r).toEqual({
      lead: "Reviewed the changes since revision 1 (49e6101, 74fbdab). Typecheck passes, the lockfile, versions and lockview tests pass (18), and the build succeeds.",
      more: true,
    });
    expect(r.lead.length).toBeLessThanOrEqual(ROUND_LEAD_MAX);
    const code = roundLead("Ran `npm test. --run` e.g. twice. " + "More words here. ".repeat(20)).lead;
    expect(code).toMatch(/^Ran `npm test. --run` e.g. twice. More words here. (More words here. )*More words here.$/);
    expect(code.length).toBeLessThanOrEqual(ROUND_LEAD_MAX);
  });

  it("drops the asides of a first sentence too long on its own, and still says there is more", () => {
    const long = `Checked the change (${"a".repeat(150)}) and ran the tests, which pass.`;
    expect(roundLead(long)).toEqual({ lead: "Checked the change and ran the tests, which pass.", more: true });
    const noAside = `Checked ${"word ".repeat(60)}end.`;
    expect(roundLead(noAside).more).toBe(true);
  });
});
