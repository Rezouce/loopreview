import { existsSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  componentOf, componentsTouched, formatTarget, globToRegExp, matchGlob, MEDIA_ID, parseTarget, targetExists, targetLabel,
  toTarget, validateManifest, type ValidateEnv,
} from "../src/core/manifest.ts";
import { importMedia, inspectMedia, MEDIA_MAX_BYTES, MEDIA_WARN_BYTES, sniff } from "../src/core/media.ts";
import type { Manifest } from "../src/core/model.ts";

/** L'exemple de la spec, avec des fichiers dont on connaît le nombre de lignes. */
const EXAMPLE = {
  version: 1,
  review: "code",
  summary: "Markdown court : ce que fait la PR, du point de vue de l'utilisateur.",
  attention: [{ level: "risk", text: "La migration supprime la colonne legacy_id.", refs: ["comments", "db/migrations/0042.sql"] }],
  media: [
    { id: "article-page", title: "Page d'un article", caption: "La liste des commentaires.", before: "shots/a.png", after: "shots/b.png" },
    { id: "post-comment", title: "Publier un commentaire", after: "shots/post.webm" },
  ],
  components: [
    {
      id: "comments", name: "Commentaires", status: "added", description: "Rôle du composant.",
      files: ["src/comments/**", "src/models/comment.ts"], dependsOn: ["articles", "users"],
    },
  ],
  diagrams: [
    {
      id: "domain", title: "Modèle de données", description: "Facultatif.",
      nodes: [
        { id: "Comment", label: "Comment", status: "added", component: "comments", note: "texte, auteur, date" },
        { id: "Article", label: "Article", status: "unchanged" },
      ],
      edges: [{ from: "Comment", to: "Article", label: "appartient à" }],
    },
  ],
  symbols: [
    {
      path: "src/comments/service.ts", name: "CommentService.create", line: 12, endLine: 40, summary: "Crée un commentaire.",
      tests: [{ path: "tests/comments.test.ts", name: "refuse un commentaire vide", line: 40, explanation: "Erreur 400." }],
    },
    { path: "src/models/comment.ts", name: "Comment", line: 1 },
  ],
};

const env: ValidateEnv = {
  lineCount: (p) => ({ "src/comments/service.ts": 50, "tests/comments.test.ts": 60, "src/models/comment.ts": 10 })[p] ?? null,
  media: () => null,
  // Les tests de forme ci-dessous n'écrivent pas `review` : il a son propre test.
  requireReview: false,
};
const errorsOf = (m: unknown, e: ValidateEnv = env) => validateManifest(m, e).errors;
const paths = (m: unknown, e: ValidateEnv = env) => errorsOf(m, e).map((x) => x.path);

describe("validation du manifeste", () => {
  it("accepte un manifeste réduit au résumé, ou à sa seule version", () => {
    expect(validateManifest({ version: 1, review: "code", summary: "Ajoute l'export CSV." })).toEqual({
      manifest: { version: 1, review: "code", summary: "Ajoute l'export CSV." },
      errors: [],
    });
    expect(validateManifest({ version: 1, review: "architecture" }).errors).toEqual([]);
  });

  it("exige le type de revue et refuse les symboles d'une revue d'architecture", () => {
    expect(validateManifest({ version: 1 }).errors).toEqual([{ path: "review", message: "valeur attendue : architecture, code (reçu : absent)" }]);
    expect(validateManifest({ version: 1, review: "design" }).errors.map((e) => e.path)).toEqual(["review"]);
    const arch = validateManifest({ ...EXAMPLE, review: "architecture" }, env).errors;
    expect(arch.map((e) => e.path)).toEqual(["symbols"]);
    expect(arch[0]!.message).toContain("interdit dans une revue d'architecture");
    // Un snapshot partagé lit les manifestes enregistrés avant le champ.
    expect(validateManifest({ version: 1, summary: "x" }, { requireReview: false }).errors).toEqual([]);
  });

  it("accepte l'exemple complet et remplit les valeurs par défaut", () => {
    const { manifest, errors } = validateManifest(EXAMPLE, env);
    expect(errors).toEqual([]);
    expect(manifest!.diagrams![0]!.edges![0]!.status).toBe("unchanged");
    expect(manifest!.symbols![0]!.tests[0]!.endLine).toBe(40);
    expect(manifest!.symbols![1]).toMatchObject({ endLine: 1, tests: [] });
    // L'entrée n'est pas modifiée.
    expect((EXAMPLE.symbols[1] as { endLine?: number }).endLine).toBeUndefined();
  });

  it("refuse une racine qui n'est pas un objet, une mauvaise version et les champs inconnus", () => {
    expect(paths([])).toEqual([""]);
    expect(paths(null)).toEqual([""]);
    expect(paths({ version: 2 })).toEqual(["version"]);
    expect(paths({})).toEqual(["version"]);
    expect(paths({ version: 1, summmary: "x" })).toEqual(["summmary"]);
    expect(paths({ version: 1, summary: 3 })).toEqual(["summary"]);
  });

  it("vérifie les points d'attention", () => {
    const e = errorsOf({ version: 1, attention: [{ level: "danger", text: "" }, { level: "risk", text: "ok", refs: [1] }, "x"] });
    expect(e.map((x) => x.path)).toEqual(["attention[2]", "attention[0].level", "attention[0].text", "attention[1].refs[0]"]);
    expect(e[1]!.message).toContain("risk, unsure, breaking");
    expect(paths({ version: 1, attention: {} })).toEqual(["attention"]);
  });

  it("vérifie les médias : avant ou après, type, fichier lisible, identifiants uniques", () => {
    const media = [
      { id: "a", title: "A" },
      { id: "b", title: "B", after: "x.svg" },
      { id: "b", title: "C", before: "ok.png" },
      { id: "d e", title: "D", after: "bad.png" },
    ];
    const e = errorsOf({ version: 1, review: "code", media }, { media: (ref) => (ref === "bad.png" ? "fichier introuvable" : null) });
    expect(e.map((x) => x.path)).toEqual(["media[2].id", "media[0]", "media[1].after", "media[3].id", "media[3].after"]);
    expect(e[2]!.message).toContain("type non accepté");
    expect(e[4]!.message).toBe("fichier introuvable");
  });

  it("vérifie les composants", () => {
    const components = [
      { id: "a", name: "A", status: "added", files: ["src/**", ""] },
      { id: "a", name: "", status: "changed", dependsOn: "b" },
    ];
    expect(paths({ version: 1, components })).toEqual([
      "components[1].id",
      "components[0].files[1]",
      "components[1].name",
      "components[1].status",
      "components[1].dependsOn",
    ]);
  });

  it("vérifie les schémas : nœuds requis, composant et extrémités connus", () => {
    const diagrams = [
      {
        id: "d", title: "D",
        nodes: [{ id: "A", status: "added", component: "nope" }, { id: "A", status: "gone" }],
        edges: [{ from: "A", to: "Z", status: "added" }],
      },
      { id: "e", title: "E" },
    ];
    const e = errorsOf({ version: 1, diagrams });
    expect(e.map((x) => x.path)).toEqual([
      "diagrams[0].nodes[1].id",
      "diagrams[0].nodes[0].component",
      "diagrams[0].nodes[1].status",
      "diagrams[0].edges[0].to",
      "diagrams[1].nodes",
    ]);
  });

  it("vérifie les lignes des symboles et des tests à la tête de branche", () => {
    const symbols = [
      { path: "src/comments/service.ts", name: "A", line: 49, endLine: 51 },
      { path: "src/comments/service.ts", name: "B", line: 10, endLine: 5 },
      { path: "src/absent.ts", name: "C", line: 1 },
      { path: "src/models/comment.ts", name: "D", line: 0, tests: [{ path: "tests/comments.test.ts", name: "t", line: 61 }] },
      { path: "src/comments/service.ts", name: "A", line: 1 },
    ];
    const e = errorsOf({ version: 1, symbols });
    expect(e.map((x) => x.path)).toEqual([
      "symbols[0].endLine",
      "symbols[1].endLine",
      "symbols[2].path",
      "symbols[3].line",
      "symbols[3].tests[0].line",
      "symbols[4].name",
    ]);
    expect(e[0]!.message).toContain("50 lignes");
    expect(e[2]!.message).toContain("n'existe pas");
    expect(e[5]!.message).toContain("en double");
  });

  it("liste toutes les erreurs d'un coup", () => {
    const e = errorsOf({ version: 3, summary: 1, components: [{ id: "x" }] });
    expect(e.length).toBe(4);
  });
});

describe("motifs glob", () => {
  it.each([
    ["src/comments/**", "src/comments/a/b.ts", true],
    ["src/comments/**", "src/commentsx/a.ts", false],
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/a/b.ts", false],
    ["**/*.test.ts", "a.test.ts", true],
    ["**/*.test.ts", "x/y/a.test.ts", true],
    ["a/**/b.ts", "a/b.ts", true],
    ["a/**/b.ts", "a/x/y/b.ts", true],
    ["src/?.ts", "src/a.ts", true],
    ["src/?.ts", "src/ab.ts", false],
    ["src/comments/", "src/comments/x.ts", true],
    ["src/(x)+.ts", "src/(x)+.ts", true],
    ["src/a.ts", "src/aats", false],
    ["./src/a.ts", "src/a.ts", true],
  ])("%s sur %s : %s", (pattern, path, expected) => {
    expect(matchGlob(pattern, path)).toBe(expected);
  });

  it("range un fichier dans le premier composant qui le couvre", () => {
    const components = [
      { id: "model", name: "M", status: "added" as const, files: ["src/models/**"] },
      { id: "all", name: "A", status: "modified" as const, files: ["src/**"] },
      { id: "none", name: "N", status: "removed" as const },
    ];
    expect(componentOf(components, "src/models/a.ts")).toBe("model");
    expect(componentOf(components, "src/x.ts")).toBe("all");
    expect(componentOf(components, "README.md")).toBeNull();
    expect(componentsTouched(components, ["README.md", "src/x.ts", "src/y.ts"])).toEqual(["all"]);
    expect(globToRegExp("src/**")).toBe(globToRegExp("src/**"));
  });
});

describe("cibles des fils", () => {
  const m = validateManifest(EXAMPLE, env).manifest as Manifest;

  it("lit et écrit les cibles de la CLI", () => {
    for (const s of ["@summary", "@attention:0", "@media:article-page", "@component:comments", "@node:domain/Comment"]) {
      expect(formatTarget(parseTarget(s)!)).toBe(s);
    }
    expect(parseTarget("@node:domain/a/b")).toEqual({ type: "node", diagram: "domain", id: "a/b" });
    for (const s of ["@summary:x", "@attention:-1", "@attention", "@node:domain", "@node:/x", "@file:a", "summary"]) {
      expect(parseTarget(s)).toBeNull();
    }
  });

  it("vérifie la forme reçue de l'API", () => {
    expect(toTarget({ type: "attention", index: 0, extra: 1 })).toEqual({ type: "attention", index: 0 });
    expect(toTarget({ type: "attention", index: "0" })).toBeNull();
    expect(toTarget({ type: "component", id: "" })).toBeNull();
    expect(toTarget({ type: "node", diagram: "d" })).toBeNull();
    expect(toTarget("summary")).toBeNull();
  });

  it("trouve la cible dans le manifeste et donne son titre", () => {
    expect(targetExists(m, { type: "node", diagram: "domain", id: "Comment" })).toBe(true);
    expect(targetExists(m, { type: "attention", index: 1 })).toBe(false);
    expect(targetExists({ version: 1 }, { type: "summary" })).toBe(false);
    expect(targetExists(null, { type: "summary" })).toBe(false);
    expect(targetLabel({ type: "component", id: "comments" }, m)).toBe("Composant « Commentaires »");
    expect(targetLabel({ type: "node", diagram: "domain", id: "Comment" }, m)).toBe("Schéma « Modèle de données », nœud « Comment »");
    expect(targetLabel({ type: "attention", index: 0 }, m)).toContain("Point d'attention 0 (risqué) : La migration");
    expect(targetLabel({ type: "media", id: "gone" }, m)).toBe("Média gone (absent du manifeste courant)");
  });

  it("rend absent un fil sur un point d'attention supprimé ou déplacé, au lieu de le rattacher au point suivant", () => {
    const text = m.attention![0]!.text;
    expect(targetExists(m, { type: "attention", index: 0, text })).toBe(true);
    const moved = { ...m, attention: [{ level: "unsure" as const, text: "Un autre point" }, m.attention![0]!] };
    expect(targetExists(moved, { type: "attention", index: 0, text })).toBe(false);
  });

  it("nettoie les chemins des symboles, des tests et des références", () => {
    const { manifest } = validateManifest(
      {
        version: 1,
        review: "code",
        attention: [{ level: "risk", text: "x", refs: ["./src/a.ts#f", "comments"] }],
        symbols: [{ path: "./src/a.ts", name: "f", line: 1, tests: [{ path: ".\\tests\\a.test.ts", name: "t", line: 1 }] }],
      },
      { lineCount: (p) => (p === "src/a.ts" || p === "tests/a.test.ts" ? 10 : null) },
    );
    expect(manifest!.symbols![0]!.path).toBe("src/a.ts");
    expect(manifest!.symbols![0]!.tests[0]!.path).toBe("tests/a.test.ts");
    expect(manifest!.attention![0]!.refs).toEqual(["src/a.ts#f", "comments"]);
    const dup = validateManifest(
      { version: 1, review: "code", symbols: [{ path: "./src/a.ts", name: "f", line: 1 }, { path: "src/a.ts", name: "f", line: 2 }] },
      { lineCount: () => 10 },
    );
    expect(dup.errors.map((e) => e.message)).toEqual(["symbole en double : src/a.ts#f"]);
  });

  it("titre d'un fil sur un point d'attention disparu : le texte enregistré, marqué absent", () => {
    const label = targetLabel({ type: "attention", index: 0, text: "Ancien point" }, m);
    expect(label).toBe("Point d'attention 0 : Ancien point (absent du manifeste courant)");
  });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);

describe("médias", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lr-media-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reconnaît les types d'après le contenu", () => {
    expect(sniff(PNG)).toBe("png");
    expect(sniff(WEBM)).toBe("webm");
    expect(sniff(Buffer.from("GIF89a....."))).toBe("gif");
    expect(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(sniff(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("webp");
    expect(sniff(Buffer.from("\0\0\0\x18ftypmp42"))).toBe("mp4");
    expect(sniff(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
  });

  it("refuse un fichier absent, au mauvais type ou trop gros, et avertit au-delà de 10 Mo", () => {
    writeFileSync(join(dir, "a.png"), PNG);
    writeFileSync(join(dir, "fake.png"), "<html>");
    writeFileSync(join(dir, "photo.JPG"), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    expect(inspectMedia(join(dir, "a.png"))).toEqual({});
    expect(inspectMedia(join(dir, "photo.JPG"))).toEqual({});
    expect(inspectMedia(join(dir, "nope.png")).error).toContain("introuvable");
    expect(inspectMedia(join(dir, "fake.png")).error).toContain("n'est pas un fichier png");
    writeFileSync(join(dir, "big.png"), PNG);
    truncateSync(join(dir, "big.png"), MEDIA_WARN_BYTES + 1);
    expect(inspectMedia(join(dir, "big.png")).warning).toContain("plus de 10 Mo");
    writeFileSync(join(dir, "huge.png"), PNG);
    truncateSync(join(dir, "huge.png"), MEDIA_MAX_BYTES + 1);
    expect(inspectMedia(join(dir, "huge.png")).error).toContain("limite");
  });

  it("copie les fichiers sous leur empreinte et garde les identifiants déjà enregistrés", () => {
    writeFileSync(join(dir, "a.png"), PNG);
    writeFileSync(join(dir, "b.webm"), WEBM);
    const store = join(dir, "store");
    const m: Manifest = { version: 1, media: [{ id: "x", title: "X", before: "a.png", after: "b.webm" }] };
    const out = importMedia(m, dir, store);
    const { before, after } = out.media![0]!;
    expect(before).toMatch(MEDIA_ID);
    expect(after).toMatch(/^[0-9a-f]{12}\.webm$/);
    expect(readFileSync(join(store, before!))).toEqual(PNG);
    expect(m.media![0]!.before).toBe("a.png");
    // Renvoyé après `lr describe --show` : rien n'est recopié.
    rmSync(join(dir, "a.png"));
    expect(importMedia(out, dir, store).media![0]!.before).toBe(before);
    expect(existsSync(join(store, before!))).toBe(true);
  });
});
