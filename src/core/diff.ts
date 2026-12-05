import type { FileDiff, Hunk } from "./model.ts";

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

export interface HunkCoordinates {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  header: string;
}

export function hunkCoordinates(line: string): HunkCoordinates | null {
  const m = line.startsWith("@@") ? HUNK.exec(line) : null;
  if (!m) return null;
  return { oldStart: +m[1]!, oldCount: m[2] === undefined ? 1 : +m[2], newStart: +m[3]!, newCount: m[4] === undefined ? 1 : +m[4], header: m[5] ?? "" };
}

/** A path as git prints it: unquoted, its escapes and octal UTF-8 bytes decoded. */
export function unquote(p: string): string {
  p = p.replace(/\t$/, "");
  if (!p.startsWith('"')) return p;
  const inner = p.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (c !== "\\") {
      bytes.push(...Buffer.from(c, "utf8"));
      continue;
    }
    const nx = inner[++i]!;
    if (/[0-7]/.test(nx)) {
      bytes.push(parseInt(inner.slice(i, i + 3), 8));
      i += 2;
    } else bytes.push(({ n: 10, t: 9, r: 13, '"': 34, "\\": 92 } as Record<string, number>)[nx] ?? nx.charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

export const stripPrefix = (p: string) => unquote(p).replace(/^[ab]\//, "");

export function pathsFromHeader(rest: string): [string, string] {
  if (rest.startsWith('"')) {
    const m = /^("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*"|\S.*)$/.exec(rest);
    if (m) return [stripPrefix(m[1]!), stripPrefix(m[2]!)];
  }
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest.startsWith("a/") && rest.slice(half + 1).startsWith("b/")) {
    return [rest.slice(2, half), rest.slice(half + 3)];
  }
  const m = /^a\/(.+?) b\/(.+)$/.exec(rest);
  return m ? [m[1]!, m[2]!] : [rest, rest];
}

export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let f: FileDiff | null = null;
  let h: Hunk | null = null;
  let o = 0;
  let n = 0;
  for (const raw of text.split("\n")) {
    const L = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (L.startsWith("diff --git ")) {
      const [a, b] = pathsFromHeader(L.slice(11));
      f = { path: b, oldPath: a, status: "modified", binary: false, oldBlob: null, newBlob: null, additions: 0, deletions: 0, hunks: [] };
      files.push(f);
      h = null;
      continue;
    }
    if (!f) continue;
    const hc = hunkCoordinates(L);
    if (hc) {
      h = { ...hc, lines: [] };
      f.hunks.push(h);
      o = h.oldStart;
      n = h.newStart;
      continue;
    }
    if (h) {
      const c = L[0];
      if (c === "+") {
        h.lines.push({ t: "+", o: null, n: n++, text: L.slice(1) });
        f.additions++;
      } else if (c === "-") {
        h.lines.push({ t: "-", o: o++, n: null, text: L.slice(1) });
        f.deletions++;
      } else if (c === " ") {
        h.lines.push({ t: " ", o: o++, n: n++, text: L.slice(1) });
      }
      continue;
    }
    if (L.startsWith("new file mode")) f.status = "added";
    else if (L.startsWith("deleted file mode")) f.status = "deleted";
    else if (L.startsWith("rename from ")) {
      f.oldPath = unquote(L.slice(12));
      f.status = "renamed";
    } else if (L.startsWith("rename to ")) f.path = unquote(L.slice(10));
    else if (L.startsWith("index ")) {
      const m = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/.exec(L);
      if (m) {
        f.oldBlob = /^0+$/.test(m[1]!) ? null : m[1]!;
        f.newBlob = /^0+$/.test(m[2]!) ? null : m[2]!;
      }
    } else if (L.startsWith("Binary files ") || L === "GIT binary patch") f.binary = true;
    else if (L.startsWith("--- ")) {
      if (L !== "--- /dev/null") f.oldPath = stripPrefix(L.slice(4));
    } else if (L.startsWith("+++ ")) {
      if (L !== "+++ /dev/null") f.path = stripPrefix(L.slice(4));
    }
  }
  for (const file of files) if (file.status === "deleted") file.path = file.oldPath;
  return files;
}
