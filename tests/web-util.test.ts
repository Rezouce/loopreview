import { describe, expect, it } from "vitest";
import { esc, hl, md, showInvisible, wdiff } from "../web/util.ts";

describe("interface : utilitaires", () => {
  it("échappe le HTML, y compris dans le Markdown", () => {
    expect(esc(`<img src=x onerror="a">`)).toBe("&lt;img src=x onerror=&quot;a&quot;&gt;");
    const html = md("Voir `<b>` et **gras**\n```\n<script>x</script>\n```");
    expect(html).toContain("<code>&lt;b&gt;</code>");
    expect(html).toContain("<b>gras</b>");
    expect(html).toContain('<pre class="mdpre">&lt;script&gt;x&lt;/script&gt;</pre>');
    expect(html).not.toContain("<script>");
  });

  it("ne crée que des liens http(s)", () => {
    expect(md("https://example.com/a?b=1")).toContain('href="https://example.com/a?b=1"');
    expect(md("javascript:alert(1)")).not.toContain("href");
  });

  it("repère les mots modifiés entre deux lignes", () => {
    expect(wdiff("export function f(row: string[]) {", "export function f(row: Cell[], sep) {")).toEqual([
      [23, 31],
      [23, 34],
    ]);
    expect(wdiff("abc", "xyz")).toBeNull();
  });

  it("colore le code et surligne la plage modifiée", () => {
    const h = hl('const a = "x" // note', "a.ts", [6, 7]);
    expect(h).toContain('<span class="kw">const</span>');
    expect(h).toContain('<span class="wd">a</span>');
    expect(h).toContain('<span class="str">&quot;x&quot;</span>');
    expect(h).toContain('<span class="com">// note</span>');
    expect(hl("# titre", "README.md", null)).toBe("# titre");
  });

  it("rend visibles les caractères invisibles et bidi", () => {
    expect(showInvisible("a﻿b")).toContain("U+FEFF");
    expect(hl('x = "‮"', "a.py", null)).toContain("U+202E");
  });
});
