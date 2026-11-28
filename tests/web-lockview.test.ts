import { describe, expect, it } from "vitest";
import { type LockSummary, summarizeLock } from "../src/core/lockfile.ts";
import { lockCountLabel, lockRawBarHTML, lockTableHTML } from "../web/lockview.ts";

const lock = (pkgs: Record<string, string>) => JSON.stringify({ packages: Object.entries(pkgs).map(([name, version]) => ({ name, version })) });
const summary = (before: Record<string, string>, after: Record<string, string>) => summarizeLock("composer.lock", lock(before), lock(after)) as LockSummary;

describe("UI: lockfile summary", () => {
  it("counts the packages and names what is more than a patch", () => {
    expect(lockCountLabel(summary({ a: "1.0.0", b: "1.0.0", c: "1.0.0" }, { a: "1.1.0", b: "1.0.1", c: "1.0.2" }))).toBe("3 packages · 1 minor update");
    expect(lockCountLabel(summary({ a: "1.0.0", b: "1.0.0" }, { a: "2.0.0", n: "1.0.0" }))).toBe("3 packages · 1 major update · 1 added · 1 removed");
    expect(lockCountLabel(summary({ a: "1.0.0" }, { a: "1.0.1" }))).toBe("1 package · patch updates only");
    expect(lockCountLabel(summary({ a: "1.0.0" }, { a: "1.0.0" }))).toBe("no version change");
  });

  it("folds patch updates under one line until asked", () => {
    const s = summary({ "doctrine/dbal": "4.5.0", "symfony/yaml": "v7.3.1" }, { "doctrine/dbal": "4.6.0", "symfony/yaml": "v7.3.4" });
    const folded = lockTableHTML(s, 3, false);
    expect(folded).toContain("doctrine/dbal");
    expect(folded).not.toContain("symfony/yaml");
    expect(folded).toContain("+ 1 patch update · show");
    expect(folded).toContain('data-act="lock-raw" data-f="3"');
    const open = lockTableHTML(s, 3, true);
    expect(open).toContain("symfony/yaml");
    expect(open).toContain("1 patch update · hide");
  });

  it("marks downgrades and escapes names", () => {
    const html = lockTableHTML(summary({ "<x>": "2.0.0" }, { "<x>": "1.0.0" }), 0, false);
    expect(html).toContain("&lt;x&gt;");
    expect(html).toContain("major ↓");
  });

  it("offers the summary from the raw diff, except when a thread pins the raw lines", () => {
    expect(lockRawBarHTML(3)).toContain('data-act="lock-raw" data-f="3"');
    expect(lockRawBarHTML(3, true)).not.toContain("data-act");
    expect(lockRawBarHTML(3, true)).toContain("a thread is on its lines");
  });
});
