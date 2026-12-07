import { afterEach, describe, expect, it } from "vitest";
import { citedPath, extract, extractText, locationText, parseLocation, readLocations, whereText } from "../src/core/extracts.ts";
import type { Extract, Location } from "../src/core/model.ts";
import { makeRepo, repoCode, type Repo } from "./helpers.ts";

let repo: Repo;
afterEach(() => repo?.cleanup());

/**
 * A change: a.ts has its line b replaced by B1 and B2, old.ts is renamed new.ts, gone.ts is
 * deleted, and " spaced.ts" is added.
 */
function change() {
  repo = makeRepo();
  repo.write("src/a.ts", "a\nb\nc\nd\n");
  repo.write("src/old.ts", "one\ntwo\nthree\nfour\nfive\n");
  repo.write("src/gone.ts", "bye\n");
  const base = repo.commit("Base");
  repo.write("src/a.ts", "a\nB1\nB2\nc\nd\n");
  repo.git("mv", "src/old.ts", "src/new.ts");
  repo.git("rm", "-q", "src/gone.ts");
  repo.write(" spaced.ts", "odd\n");
  const head = repo.commit("Head");
  return { base, head, code: repoCode(repo.dir, base, head, "C:/work/checkout") };
}

const at = (path: string, lineStart: number, lineEnd: number, side: "head" | "base" = "head"): Location => ({ path, lineStart, lineEnd, side, role: "problem", note: "Here." });
const marks = (x: Extract | string) => (typeof x === "string" ? x : x.lines.map((l) => `${l.t}${l.o ?? ""}/${l.n ?? ""} ${l.text}`));

describe("an extract", () => {
  it("shows the lines of the head with + on the added ones and the removed lines among them, at the head's commit", () => {
    const { head, code } = change();
    const x = extract(at("src/a.ts", 1, 4), code);
    expect(marks(x)).toEqual([" /1 a", "-2/ b", "+/2 B1", "+/3 B2", " /4 c"]);
    expect(x).toMatchObject({ commit: head, path: "src/a.ts", side: "head" });
    // Removed lines before the first line shown stay out: the extract starts where the location does.
    expect(marks(extract(at("src/a.ts", 2, 2), code))).toEqual(["+/2 B1"]);
  });

  it("shows the lines of the base with − on the removed ones, at the base's commit", () => {
    const { base, code } = change();
    const x = extract(at("src/a.ts", 1, 3, "base"), code);
    expect(marks(x)).toEqual([" 1/ a", "-2/ b", " 3/ c"]);
    expect(x).toMatchObject({ commit: base, side: "base" });
    expect(marks(extract(at("src/gone.ts", 1, 1, "base"), code))).toEqual(["-1/ bye"]);
  });

  it("reads lines outside the diff, unmarked", () => {
    const { code } = change();
    expect(marks(extract(at("src/new.ts", 4, 5), code))).toEqual([" /4 four", " /5 five"]);
  });

  it("says why it cannot be read: a file the side does not hold, or lines outside the file", () => {
    const { code } = change();
    expect(extract(at("src/gone.ts", 1, 1), code)).toBe('"src/gone.ts" is no file of the head: give its path from the root of the repository, as the head names it');
    expect(extract(at("src/new.ts", 1, 1, "base"), code)).toBe('"src/new.ts" is no file of the base: give its path from the root of the repository, as the base names it');
    expect(extract(at("src/a.ts", 4, 9), code)).toBe('lines 4-9 of "src/a.ts" fall outside the file, which has 5 lines in the head');
    // One line past the end is outside too; the last line is not.
    expect(extract(at("src/a.ts", 6, 6), code)).toBe('lines 6-6 of "src/a.ts" fall outside the file, which has 5 lines in the head');
    expect(extract(at("src/a.ts", 5, 5), code)).not.toBeTypeOf("string");
  });

  it("refuses a binary file: it has no lines to show", () => {
    repo = makeRepo();
    repo.write("src/a.ts", "a\n");
    const base = repo.commit("Base");
    repo.write("img.bin", "PNG\0\0data\n");
    const head = repo.commit("Head");
    expect(extract(at("img.bin", 1, 1), repoCode(repo.dir, base, head, "C:/work/checkout"))).toBe('"img.bin" is a binary file: point at a text file');
  });
});

describe("a cited path", () => {
  it("names a renamed file as the side of its lines names it", () => {
    const { code } = change();
    for (const named of ["src/old.ts", "src/new.ts"]) {
      expect(citedPath(named, "base", code)).toBe("src/old.ts");
      expect(citedPath(named, "head", code)).toBe("src/new.ts");
    }
  });

  it("starts an absolute path at the reviewer's checkout, and reads backslashes, ./ and line breaks around it", () => {
    const { code } = change();
    expect(citedPath("C:\\work\\checkout\\src\\a.ts", "head", code)).toBe("src/a.ts");
    expect(citedPath("c:/work/checkout/src/a.ts", "head", code)).toBe("src/a.ts");
    expect(citedPath("./src/a.ts", "head", code)).toBe("src/a.ts");
    expect(citedPath("src/a.ts\n", "head", code)).toBe("src/a.ts");
    expect(citedPath(" spaced.ts", "head", code)).toBe(" spaced.ts");
  });
});

describe("the locations a reviewer gives", () => {
  const given = (over: Record<string, unknown> = {}) => ({ path: "src/a.ts", line_start: 2, line_end: 3, side: "head", role: "problem", note: "The new lines.", ...over });

  it("are read with their code, a range given end first the right way round", () => {
    const { code } = change();
    const { locations, issues } = readLocations([given({ line_start: 3, line_end: 2 }), given({ path: "src/old.ts", side: "head", role: "context", line_start: 1, line_end: 1 })], code);
    expect(issues).toEqual([]);
    expect(locations.map((l) => [locationText(l), l.role, marks(l)])).toEqual([
      ["src/a.ts:2-3", "problem", ["+/2 B1", "+/3 B2"]],
      ["src/new.ts:1", "context", [" /1 one"]],
    ]);
  });

  it("give every reason a location cannot be read at once, each named by its place in the list", () => {
    const { code } = change();
    const { issues } = readLocations(
      [given({ line_start: "2", side: "new", role: "bug", note: " " }), given({ path: "nope.ts" }), given({ path: null, line_end: 0 }), "src/a.ts:2"],
      code,
    );
    expect(issues).toEqual([
      'location 1: its line_start "2" is not a line number: give a JSON number, whole and from 1; its side "new" is neither head nor base; its role "bug" is none of problem, context, change; it has no note: say in one sentence why this place is shown',
      'location 2: "nope.ts" is no file of the head: give its path from the root of the repository, as the head names it',
      "location 3: its line_end 0 is not a line number: give a JSON number, whole and from 1; it has no path",
      "location 4 is no object",
    ]);
    expect(readLocations("src/a.ts", code).issues).toEqual(["its locations are no list"]);
    expect(readLocations(undefined, code)).toEqual({ locations: [], issues: [] });
  });

  it("take the side and role an owner's response sets", () => {
    expect(parseLocation(given({ side: undefined, role: undefined }), { side: "head", role: "change" })).toEqual({
      location: { path: "src/a.ts", lineStart: 2, lineEnd: 3, side: "head", role: "change", note: "The new lines." },
    });
  });
});

describe("where a point is, in words", () => {
  it("names its first problem location and counts the others, at the base too", () => {
    const loc = (path: string, role: Location["role"], side: Location["side"] = "head") => ({ ...at(path, 3, 3, side), role });
    expect(whereText([loc("b.ts", "context"), loc("a.ts", "problem")])).toBe("a.ts:3 and 1 more place");
    expect(whereText([loc("a.ts", "problem", "base")])).toBe("a.ts:3 before the change");
    expect(whereText([])).toBe("whole change");
    expect(whereText([], true)).toBe("the request");
    expect(locationText(at("a.ts", 3, 5))).toBe("a.ts:3-5");
  });

  it("shows a prompt at most 60 lines of an extract, its marks and a fence its code does not hold", () => {
    const lines = Array.from({ length: 70 }, (_, i) => ({ t: i % 2 ? ("+" as const) : (" " as const), o: null, n: i + 1, text: i === 3 ? "```" : `l${i + 1}` }));
    const text = extractText({ ...at("a.ts", 1, 70), commit: "c".repeat(40), lines });
    expect(text.startsWith(`problem: a.ts:1-70, at ${"c".repeat(10)}. Here.\n~~~~\n 1   l1\n 2 + l2\n`)).toBe(true);
    expect(text).toContain("\n60 + l60\n~~~~\n(10 more lines: read them with git)");
    expect(text).not.toContain("l61");
  });
});
