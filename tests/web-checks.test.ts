import { describe, expect, it } from "vitest";
import { checksListHTML } from "../web/checks.ts";

describe("checksListHTML", () => {
  it("lists each check with how it was done, what, and the result when there is one", () => {
    const html = checksListHTML([
      { how: "ran", what: "npm test", result: "12 pass" },
      { how: "browser", what: "the export at 390px" },
      { how: "read", what: "the <diff>" },
      { how: "measured", what: "the build", result: "1.2 s" },
    ]);
    expect(html).toMatch(/^<ul class="chks">/);
    expect(html).toContain('<span class="chow h-ran"');
    expect(html).toContain('npm test<span class="cres"> → 12 pass</span>');
    expect(html).toContain('<span class="chow h-browser"');
    expect(html).toContain('<span class="cwhat">the export at 390px</span>');
    expect(html).toContain("the &lt;diff&gt;");
    expect(html).toContain('<span class="chow h-measured"');
    expect(html.match(/<li>/g)).toHaveLength(4);
  });
});
