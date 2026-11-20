import { describe, expect, it } from "vitest";
import type { FileView, ManifestView, ReviewView, ThreadView } from "../src/core/model.ts";
import { componentPaths } from "../web/architecture.ts";
import {
  CODE_MODE_KEY, codeSections, effectiveMode, fileShownIn, pillLine, placeOf, readCodeMode, saveCodeMode, symbolsIn, testOfThread, testsLabel,
  withFreshTests,
} from "../web/code.ts";

const groups = [
  { id: "comments", files: ["src/comments/service.ts", "src/comments/model.ts"] },
  { id: null, files: ["config/app.json", "tests/comments.test.ts"] },
];
const view = { codeGroups: groups, hiddenTests: ["tests/articles.test.ts"] };

const mv = {
  symbols: [
    { path: "src/comments/service.ts", start: 9, end: 16, outdated: false, tests: [{ path: "tests/comments.test.ts", start: 5, end: 9, outdated: false }] },
    { path: "src/services/articles.ts", start: 6, end: 10, outdated: true, tests: [
      { path: "tests/articles.test.ts", start: 9, end: 12, outdated: false },
      { path: "tests/articles.test.ts", start: 14, end: 18, outdated: false },
    ] },
  ],
} as unknown as ManifestView;

/** Stockage en mémoire, ou qui lève comme en navigation privée stricte. */
function memory(fail = false): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => {
      if (fail) throw new Error("SecurityError");
      return m.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (fail) throw new Error("QuotaExceededError");
      m.set(k, v);
    },
  } as Storage;
}

describe("interface : onglet Code", () => {
  it("en « Depuis ma revue », remet dans Hors composants un test masqué modifié depuis la revue", () => {
    const view = { codeGroups: [{ id: "a", files: ["src/a.ts"] }], hiddenTests: ["tests/a.test.ts", "tests/b.test.ts"] };
    expect(withFreshTests(view, null)).toBe(view);
    expect(withFreshTests(view, new Set(["src/a.ts"]))).toBe(view);
    expect(withFreshTests(view, new Set(["tests/b.test.ts"]))).toEqual({
      codeGroups: [{ id: "a", files: ["src/a.ts"] }, { id: null, files: ["tests/b.test.ts"] }],
      hiddenTests: ["tests/a.test.ts"],
    });
    // La vue d'origine n'est pas modifiée.
    expect(view.codeGroups).toEqual([{ id: "a", files: ["src/a.ts"] }]);
  });

  it("retient le mode choisi dans le navigateur et survit à un stockage inaccessible", () => {
    const s = memory();
    expect(readCodeMode(() => s)).toBeNull();
    saveCodeMode("files", () => s);
    expect(s.getItem(CODE_MODE_KEY)).toBe("files");
    expect(readCodeMode(() => s)).toBe("files");
    s.setItem(CODE_MODE_KEY, "n'importe quoi");
    expect(readCodeMode(() => s)).toBeNull();
    const broken = memory(true);
    expect(readCodeMode(() => broken)).toBeNull();
    expect(() => saveCodeMode("components", () => broken)).not.toThrow();
    expect(readCodeMode(() => undefined)).toBeNull();
  });

  it("affiche par composant par défaut quand le manifeste en a, sinon par fichier", () => {
    expect(effectiveMode(null, groups)).toBe("components");
    expect(effectiveMode("files", groups)).toBe("files");
    expect(effectiveMode("components", null)).toBe("files");
  });

  it("donne les sections dans l'ordre affiché, filtres appliqués", () => {
    const all = ["config/app.json", "src/comments/model.ts", "src/comments/service.ts", "tests/articles.test.ts", "tests/comments.test.ts"];
    expect(codeSections(view, "files", all)).toEqual([{ id: undefined, paths: all }]);
    expect(codeSections(view, "components", all)).toEqual([
      { id: "comments", paths: ["src/comments/service.ts", "src/comments/model.ts"] },
      { id: null, paths: ["config/app.json", "tests/comments.test.ts"] },
    ]);
    // Un groupe vidé par le filtre disparaît ; le test masqué n'apparaît dans aucun groupe.
    expect(codeSections(view, "components", ["config/app.json", "tests/articles.test.ts"])).toEqual([{ id: null, paths: ["config/app.json"] }]);
    expect(codeSections({ codeGroups: null }, "components", all)).toEqual([{ id: undefined, paths: all }]);
  });

  it("sait si un fichier est affiché dans le mode courant", () => {
    expect(fileShownIn(view, "components", "tests/articles.test.ts")).toBe(false);
    expect(fileShownIn(view, "files", "tests/articles.test.ts")).toBe(true);
    expect(fileShownIn(view, "components", "config/app.json")).toBe(true);
    expect(fileShownIn({ codeGroups: null, hiddenTests: [] }, "components", "x")).toBe(true);
  });

  it("place la pastille d'un symbole sur sa première ligne affichée", () => {
    const p = { path: "a.ts", start: 10, end: 20, outdated: false };
    expect(pillLine(p, [1, 2, 3, 10, 11])).toBe(10);
    expect(pillLine(p, [1, 2, 14, 15, 30])).toBe(14);
    expect(pillLine(p, [1, 2, 3, 30])).toBeNull();
  });

  it("libellés des pastilles et des emplacements", () => {
    expect(testsLabel(0)).toBe("aucun test");
    expect(testsLabel(1)).toBe("1 test");
    expect(testsLabel(3)).toBe("3 tests");
    expect(placeOf({ path: "t.ts", start: 4, end: 9, outdated: false })).toBe("t.ts:4-9");
    expect(placeOf({ path: "t.ts", start: 4, end: 4, outdated: false })).toBe("t.ts:4");
    expect(symbolsIn(mv, "src/services/articles.ts")).toEqual([1]);
    expect(symbolsIn(null, "x")).toEqual([]);
  });

  it("retrouve le test déclaré qui contient un fil", () => {
    const line = (path: string, start: number, end = start, side: "new" | "old" = "new") => ({ pos: { path, start, end, side } }) as ThreadView;
    expect(testOfThread(mv, line("tests/articles.test.ts", 15, 16))).toEqual({ sym: 1, test: 1 });
    expect(testOfThread(mv, line("tests/articles.test.ts", 12, 14))).toBeNull();
    expect(testOfThread(mv, line("tests/articles.test.ts", 10, 10, "old"))).toBeNull();
    expect(testOfThread(mv, { ...line("tests/comments.test.ts", 5), target: { type: "summary" } } as ThreadView)).toBeNull();
    expect(testOfThread(null, line("tests/comments.test.ts", 5))).toBeNull();
  });

  it("compte les fichiers d'un composant comme l'onglet Code les range", () => {
    const files = ["src/comments/service.ts", "tests/comments.test.ts"].map((path) => ({ path }) as FileView);
    const manifest = { current: { data: { version: 1, components: [{ id: "comments", name: "C", status: "added", files: ["src/comments/**", "tests/**"] }] } } } as ManifestView;
    expect(componentPaths({ ...view, files, manifest } as Pick<ReviewView, "codeGroups" | "files" | "manifest">, "comments")).toEqual(groups[0]!.files);
    // Sans regroupement : les motifs du composant.
    expect(componentPaths({ codeGroups: null, files, manifest }, "comments")).toEqual(["src/comments/service.ts", "tests/comments.test.ts"]);
    expect(componentPaths({ codeGroups: groups, files, manifest }, "absent")).toEqual([]);
  });
});
