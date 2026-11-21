import { describe, expect, it } from "vitest";
import { changesCovered, groupFiles, isStructureLine, structureMask } from "../src/core/grouping.ts";
import type { DiffLine, FileDiff, Manifest, ManifestComponent, SymbolPosition } from "../src/core/model.ts";

const add = (n: number, text = "x"): DiffLine => ({ t: "+", o: null, n, text });
const del = (o: number, text = "x"): DiffLine => ({ t: "-", o, n: null, text });
const ctx = (o: number, n: number): DiffLine => ({ t: " ", o, n, text: "c" });

/** Un fichier du diff avec un seul hunk ; `newStart` vaut la première ligne côté nouveau du hunk. */
function file(path: string, lines: DiffLine[], extra: Partial<FileDiff> = {}): FileDiff {
  const news = lines.filter((l) => l.n !== null).map((l) => l.n!);
  const olds = lines.filter((l) => l.o !== null).map((l) => l.o!);
  return {
    path,
    oldPath: path,
    status: "modified",
    binary: false,
    oldBlob: null,
    newBlob: null,
    additions: lines.filter((l) => l.t === "+").length,
    deletions: lines.filter((l) => l.t === "-").length,
    hunks: lines.length
      ? [{ oldStart: olds[0] ?? 0, oldCount: olds.length, newStart: news[0] ?? 0, newCount: news.length, header: "", lines }]
      : [],
    ...extra,
  };
}

const components: ManifestComponent[] = [
  { id: "model", name: "Modèle", status: "added", files: ["src/models/**"] },
  { id: "all", name: "Tout src", status: "modified", files: ["src/**", "tests/comments.test.ts"] },
  { id: "empty", name: "Sans fichier", status: "removed", files: ["nothing/**"] },
];
const manifest = (extra: Partial<Manifest> = {}): Manifest => ({ version: 1, components, ...extra });
const test = (path: string, start: number, end: number) => ({ path, start, end, outdated: false });
const sym = (path: string, tests: ReturnType<typeof test>[]): SymbolPosition => ({ path, start: 1, end: 3, outdated: false, tests });

describe("regroupement du code par composant", () => {
  it("suit l'ordre des composants, range un fichier dans le premier qui le couvre et finit par « Hors composants »", () => {
    const files = [file("README.md", [add(1)]), file("src/x.ts", [add(1)]), file("src/models/a.ts", [add(1)]), file("config/app.json", [add(1)])];
    expect(groupFiles(manifest(), [], files)).toEqual({
      groups: [
        { id: "model", files: ["src/models/a.ts"] },
        { id: "all", files: ["src/x.ts"] },
        { id: null, files: ["README.md", "config/app.json"] },
      ],
      hiddenTests: [],
    });
  });

  it("range un fichier supprimé dans son composant s'il correspond à un motif, sinon hors composants ; un renommage par son ancien chemin", () => {
    const files = [
      file("src/models/old.ts", [del(1), del(2)], { status: "deleted" }),
      file("legacy/csv.ts", [del(1)], { status: "deleted" }),
      file("lib/moved.ts", [], { status: "renamed", oldPath: "src/models/moved.ts" }),
    ];
    expect(groupFiles(manifest(), [], files)!.groups).toEqual([
      { id: "model", files: ["src/models/old.ts", "lib/moved.ts"] },
      { id: null, files: ["legacy/csv.ts"] },
    ]);
  });

  it("masque un fichier de test dont toutes les lignes modifiées sont dans des tests déclarés", () => {
    // Deux tests ajoutés (9-12 et 14-18) séparés par des lignes vides : les lignes vides ne comptent pas.
    const t = file("tests/articles.test.ts", [ctx(7, 7), add(8, ""), ...[9, 10, 11, 12].map((n) => add(n)), add(13, "  "), ...[14, 15, 16, 17, 18].map((n) => add(n))]);
    const symbols = [sym("src/services/articles.ts", [test("tests/articles.test.ts", 9, 12), test("tests/articles.test.ts", 14, 18)])];
    const g = groupFiles(manifest(), symbols, [file("src/services/articles.ts", [add(2)]), t])!;
    expect(g.hiddenTests).toEqual(["tests/articles.test.ts"]);
    expect(g.groups).toEqual([{ id: "all", files: ["src/services/articles.ts"] }]);
  });

  it("envoie hors composants un fichier de test dont une ligne modifiée n'est dans aucun test déclaré, même couvert par un motif", () => {
    const t = file("tests/comments.test.ts", [add(1, "const fixture = makeComment();"), add(2), add(3)]);
    const g = groupFiles(manifest(), [sym("src/c.ts", [test("tests/comments.test.ts", 2, 3)])], [file("src/c.ts", [add(2)]), t])!;
    expect(g.hiddenTests).toEqual([]);
    expect(g.groups).toEqual([{ id: "all", files: ["src/c.ts"] }, { id: null, files: ["tests/comments.test.ts"] }]);
  });

  it("masque un nouveau fichier de test dont seuls les imports et la structure sont hors des tests déclarés", () => {
    const t = file("tests/new.test.ts", [
      add(1, 'import { describe, expect, it } from "vitest";'),
      add(2, ""),
      add(3, 'describe("CommentService", () => {'),
      ...[4, 5, 6].map((n) => add(n)),
      add(7, "});"),
    ], { status: "added" });
    const g = groupFiles(manifest(), [sym("src/c.ts", [test("tests/new.test.ts", 4, 6)])], [file("src/c.ts", [add(2)]), t])!;
    expect(g.hiddenTests).toEqual(["tests/new.test.ts"]);
  });

  it("masque un nouveau fichier de test dont l'import tient sur plusieurs lignes", () => {
    const t = file("tests/new.test.ts", [
      add(1, "import {"),
      add(2, "  describe,"),
      add(3, "  it,"),
      add(4, '} from "vitest";'),
      ...[5, 6].map((n) => add(n)),
    ], { status: "added" });
    const g = groupFiles(manifest(), [sym("src/c.ts", [test("tests/new.test.ts", 5, 6)])], [file("src/c.ts", [add(2)]), t])!;
    expect(g.hiddenTests).toEqual(["tests/new.test.ts"]);
  });

  it("ne masque pas un fichier de test dont le symbole n'a pas de pastille (hors des parties affichées du diff)", () => {
    const t = file("tests/a.test.ts", [add(4), add(5)]);
    const far: SymbolPosition = { path: "src/c.ts", start: 40, end: 45, outdated: false, tests: [test("tests/a.test.ts", 4, 5)] };
    const g = groupFiles(manifest(), [far], [file("src/c.ts", [add(2)]), t])!;
    expect(g.hiddenTests).toEqual([]);
    expect(g.groups.flatMap((x) => x.files)).toContain("tests/a.test.ts");
  });

  it("garde visible un fichier de test entièrement supprimé, renommé ou binaire", () => {
    const symbols = [sym("src/c.ts", [test("tests/gone.test.ts", 1, 10), test("tests/moved.test.ts", 1, 10), test("tests/snap.bin", 1, 10)])];
    const files = [
      file("tests/gone.test.ts", [del(1), del(2)], { status: "deleted" }),
      file("tests/moved.test.ts", [ctx(1, 1), add(2)], { status: "renamed", oldPath: "tests/old.test.ts" }),
      file("tests/snap.bin", [], { binary: true }),
    ];
    const g = groupFiles(manifest(), symbols, files)!;
    expect(g.hiddenTests).toEqual([]);
    expect(g.groups).toEqual([{ id: null, files: ["tests/gone.test.ts", "tests/moved.test.ts", "tests/snap.bin"] }]);
  });

  it("lit comme du code un fichier qui porte aussi un symbole déclaré", () => {
    const symbols = [sym("src/models/a.ts", [test("src/models/a.ts", 5, 9)])];
    const g = groupFiles(manifest(), symbols, [file("src/models/a.ts", [add(6)])])!;
    expect(g).toEqual({ groups: [{ id: "model", files: ["src/models/a.ts"] }], hiddenTests: [] });
  });

  it("ne regroupe rien sans manifeste ni sans composant", () => {
    const files = [file("src/x.ts", [add(1)])];
    expect(groupFiles(null, [], files)).toBeNull();
    expect(groupFiles(manifest({ components: [] }), [], files)).toBeNull();
    expect(groupFiles({ version: 1, summary: "Résumé" }, [sym("src/x.ts", [test("t.ts", 1, 1)])], files)).toBeNull();
  });
});

describe("lignes de structure d'un fichier de test", () => {
  it("reconnaît imports, ouverture de groupe et ponctuation fermante", () => {
    for (const l of ['import { a } from "./a.ts";', "import './setup';", "const x = require('x');", "from a.b import c", "use App\Models\Comment;", 'describe("x", () => {', "describe.each('x', function () {", "});", "  ]);", ""]) {
      expect(isStructureLine(l), l).toBe(true);
    }
  });

  it("ne tolère pas le code de préparation ni les assertions", () => {
    for (const l of ["beforeEach(() => {", "const comment = makeComment();", "expect(x).toBe(1);", "function helper() {"]) {
      expect(isStructureLine(l), l).toBe(false);
    }
  });
});

describe("lignes modifiées couvertes par des tests", () => {
  it("ne masque pas la suppression d'un helper déplacé, même remplacé par un import", () => {
    const moved = file("t.ts", [ctx(1, 1), del(2, "function makeComment() {"), del(3, "  return {};"), del(4, "}"), add(2, 'import { makeComment } from "./helpers";'), ctx(5, 3)]);
    expect(changesCovered(moved, [{ start: 10, end: 20 }])).toBe(false);
    // Un test renommé juste en dessous ne couvre pas le beforeEach supprimé au-dessus de lui.
    const setup = file("t.ts", [
      ctx(9, 9),
      del(10, "beforeEach(() => {"),
      del(11, "  db.reset();"),
      del(12, "});"),
      del(13, 'it("ancien nom", () => {'),
      add(10, 'it("nouveau nom", () => {'),
      ctx(14, 11),
    ]);
    expect(changesCovered(setup, [{ start: 10, end: 13 }])).toBe(false);
    // Un remplacement ligne pour ligne dans un test reste couvert.
    expect(changesCovered(file("t.ts", [ctx(9, 9), del(10, "expect(a).toBe(1);"), add(10, "expect(a).toBe(2);"), ctx(11, 11)]), [{ start: 9, end: 12 }])).toBe(true);
    // Retirer un import inutile reste toléré.
    expect(changesCovered(file("t.ts", [ctx(1, 1), del(2, 'import { x } from "x";'), ctx(3, 2)]), [{ start: 10, end: 20 }])).toBe(true);
  });

  it("calcule les imports sur plusieurs lignes hunk par hunk, contexte compris", () => {
    const c = (o: number, n: number, text: string): DiffLine => ({ t: " ", o, n, text });
    // Un nom ajouté à un import existant : ouverture et fermeture sont en contexte.
    const name = file("t.ts", [c(1, 1, "import {"), c(2, 2, "  a,"), add(3, "  b,"), c(3, 4, '} from "x";')]);
    expect(changesCovered(name, [{ start: 10, end: 20 }])).toBe(true);
    // L'ouverture changée dans un hunk ne se ferme pas sur une parenthèse d'un autre hunk.
    const h1 = { oldStart: 1, oldCount: 2, newStart: 1, newCount: 2, header: "", lines: [del(1, "from app.models import ("), add(1, "from app.db.models import ("), c(2, 2, "    Comment,")] };
    const h2 = { oldStart: 30, oldCount: 0, newStart: 30, newCount: 3, header: "", lines: [add(30, "    db = make_db("), add(31, "        url,"), add(32, ")")] };
    const split: FileDiff = { ...file("t.py", []), hunks: [h1, h2], additions: 4, deletions: 1 };
    expect(changesCovered(split, [{ start: 50, end: 60 }])).toBe(false);
  });

  it("reconnaît le corps d'un import sur plusieurs lignes", () => {
    expect(structureMask(["import {", "  a,", "  b as c,", '} from "x";', "  a,"])).toEqual([true, true, true, true, false]);
    expect(structureMask(["from pkg.mod import (", "    a,", ")"])).toEqual([true, true, true]);
    expect(structureMask(["import {", "  a,"])).toEqual([false, false]);
  });

  const ranges = [{ start: 5, end: 9 }];
  it("vérifie chaque ligne ajoutée non vide", () => {
    expect(changesCovered(file("t.ts", [ctx(4, 4), add(5), add(6), ctx(5, 7)]), ranges)).toBe(true);
    expect(changesCovered(file("t.ts", [add(4), add(5)]), ranges)).toBe(false);
    expect(changesCovered(file("t.ts", [add(4, ""), add(5)]), ranges)).toBe(true);
  });

  it("couvre une suppression au milieu d'un test, pas une suppression à sa lisière", () => {
    expect(changesCovered(file("t.ts", [ctx(6, 6), del(7), ctx(8, 7)]), ranges)).toBe(true);
    expect(changesCovered(file("t.ts", [ctx(9, 9), del(10), ctx(11, 10)]), ranges)).toBe(false);
    // Remplacement : les lignes supprimées suivent le sort des lignes ajoutées du même bloc.
    expect(changesCovered(file("t.ts", [ctx(4, 4), del(5), add(5), ctx(6, 6)]), ranges)).toBe(true);
  });

  it("ne tient pas pour couvert un fichier sans ligne modifiée", () => {
    expect(changesCovered(file("t.ts", []), ranges)).toBe(false);
    expect(changesCovered(file("t.ts", [add(5)], { binary: true }), ranges)).toBe(false);
  });
});
