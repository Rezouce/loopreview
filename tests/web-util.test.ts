import { describe, expect, it } from "vitest";
import { esc, hl, md, showInvisible, wdiff } from "../web/util.ts";

describe("UI: utilities", () => {
  it("escapes HTML, including in Markdown", () => {
    expect(esc(`<img src=x onerror="a">`)).toBe("&lt;img src=x onerror=&quot;a&quot;&gt;");
    const html = md("See `<b>` and **bold**\n```\n<script>x</script>\n```");
    expect(html).toContain("<code>&lt;b&gt;</code>");
    expect(html).toContain("<b>bold</b>");
    expect(html).toContain('<pre class="mdpre">&lt;script&gt;x&lt;/script&gt;</pre>');
    expect(html).not.toContain("<script>");
  });

  it("shows pasted images, and a placeholder where no media URL is given", () => {
    const src = "Look **here**:\n![a <b> shot](media:0123456789ab.png) and `x`";
    const html = md(src, (id) => `/m/${id}`);
    expect(html).toContain('<img src="/m/0123456789ab.png" alt="a &lt;b&gt; shot" loading="lazy">');
    expect(html).toContain('data-act="cimg"');
    expect(html).toContain("<b>here</b>");
    expect(html).toContain("<code>x</code>");
    expect(md(src)).toContain('<span class="cimg-ph">[a &lt;b&gt; shot]</span>');
    expect(md(src)).not.toContain("<img");
    expect(md("![x](media:../../a.png)", (id) => `/m/${id}`)).not.toContain("<img");
  });

  it("only creates http(s) links", () => {
    expect(md("https://example.com/a?b=1")).toContain('href="https://example.com/a?b=1"');
    expect(md("javascript:alert(1)")).not.toContain("href");
  });

  it("spots the changed words between two lines", () => {
    expect(wdiff("export function f(row: string[]) {", "export function f(row: Cell[], sep) {")).toEqual([
      [23, 31],
      [23, 34],
    ]);
    expect(wdiff("abc", "xyz")).toBeNull();
  });

  it("colors code and highlights the changed range", () => {
    const h = hl('const a = "x" // note', "a.ts", [6, 7]);
    expect(h).toContain('<span class="kw">const</span>');
    expect(h).toContain('<span class="wd">a</span>');
    expect(h).toContain('<span class="str">&quot;x&quot;</span>');
    expect(h).toContain('<span class="com">// note</span>');
    expect(hl("# title", "README.md", null)).toBe("# title");
  });

  it("makes invisible and bidi characters visible", () => {
    expect(showInvisible("a﻿b")).toContain("U+FEFF");
    expect(hl('x = "‮"', "a.py", null)).toContain("U+202E");
  });
});
