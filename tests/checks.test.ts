import { describe, expect, it } from "vitest";
import { CHECK_TEXT_MAX, CHECKS_MAX, checkLine, parseChecks, readChecks } from "../src/core/checks.ts";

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
