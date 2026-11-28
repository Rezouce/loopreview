import { describe, expect, it } from "vitest";
import {
  HINT_KEY, hintPending, LAYOUT_KEY, markHintSeen, MIN_SPLIT_WIDTH, readLayout, readWrap, saveLayout, saveWrap, shownLayout, toggledLayout, viewMenuHTML,
  type ViewMenuState, WRAP_KEY,
} from "../web/viewmenu.ts";

function memory(fail = false) {
  const m = new Map<string, string>();
  const s = {
    getItem: (k: string) => {
      if (fail) throw new Error("SecurityError");
      return m.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (fail) throw new Error("QuotaExceededError");
      m.set(k, v);
    },
  } as Storage;
  return { m, store: () => s };
}

const base: ViewMenuState = { open: true, mode: "components", layout: "auto", shown: "unified", wrap: true, panel: false, comments: 3 };

describe("UI: View menu of the Code tab", () => {
  it('in "auto", draws side by side only when the diff has room for two readable columns', () => {
    expect(shownLayout("auto", MIN_SPLIT_WIDTH)).toBe("split");
    expect(shownLayout("auto", MIN_SPLIT_WIDTH - 1)).toBe("unified");
    expect(shownLayout("auto", 375)).toBe("unified");
  });

  it("keeps a forced layout whatever the room", () => {
    expect(shownLayout("split", 300)).toBe("split");
    expect(shownLayout("unified", 3000)).toBe("unified");
  });

  it("the u key forces the layout opposite to the one on screen", () => {
    expect(toggledLayout("split")).toBe("unified");
    expect(toggledLayout("unified")).toBe("split");
  });

  it("remembers the layout and line wrap per viewer, auto and wrap by default", () => {
    const { m, store } = memory();
    expect(readLayout(store)).toBe("auto");
    expect(readWrap(store)).toBe(true);
    saveLayout("split", store);
    saveWrap(false, store);
    expect(m.get(LAYOUT_KEY)).toBe("split");
    expect(m.get(WRAP_KEY)).toBe("0");
    expect(readLayout(store)).toBe("split");
    expect(readWrap(store)).toBe(false);
    m.set(LAYOUT_KEY, "bogus");
    expect(readLayout(store)).toBe("auto");
  });

  it("shows the shortcuts hint until it has been seen once", () => {
    const { m, store } = memory();
    expect(hintPending(store)).toBe(true);
    markHintSeen(store);
    expect(m.has(HINT_KEY)).toBe(true);
    expect(hintPending(store)).toBe(false);
  });

  it("falls back to the defaults when storage throws or is missing", () => {
    const { store } = memory(true);
    expect(readLayout(store)).toBe("auto");
    expect(readWrap(store)).toBe(true);
    expect(() => saveLayout("unified", store)).not.toThrow();
    expect(() => markHintSeen(store)).not.toThrow();
    expect(readLayout(() => undefined)).toBe("auto");
    expect(hintPending(() => undefined)).toBe(true);
  });

  it("closed, renders only the View button", () => {
    const h = viewMenuHTML({ ...base, open: false });
    expect(h).toContain('data-act="view-menu"');
    expect(h).toContain('aria-expanded="false"');
    expect(h).not.toContain("vm-pop");
  });

  it("open, offers grouping, the three layouts, wrap, the comments panel and the shortcuts", () => {
    const h = viewMenuHTML(base);
    expect(h).toContain('aria-expanded="true"');
    expect(h).toContain('role="menu"');
    expect(h).toMatch(/aria-checked="true"[^>]*data-act="code-mode" data-mode="components"/);
    expect(h).toMatch(/aria-checked="true"[^>]*data-act="view" data-v="auto"/);
    expect(h).toContain("Auto · unified");
    expect(h).toMatch(/aria-checked="true"[^>]*data-act="wrap"/);
    expect(h).toMatch(/aria-checked="false"[^>]*data-act="panel"/);
    expect(h).toContain('data-act="help"');
  });

  it("leaves grouping out when the review has no components", () => {
    const h = viewMenuHTML({ ...base, mode: null, layout: "split", shown: "split" });
    expect(h).not.toContain('data-act="code-mode"');
    expect(h).toContain("Side by side</span>");
  });
});
