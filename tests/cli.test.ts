import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GUIDE } from "../src/cli/guide.ts";
import { Projects } from "../src/core/projects.ts";
import { CONFIG_DIR, lines, lr, makeRepo, type Repo } from "./helpers.ts";

let repo: Repo;

beforeEach(() => {
  repo = makeRepo();
  repo.write("src/csv.ts", lines(20));
  repo.commit("init");
  repo.git("checkout", "-q", "-b", "feat/csv");
  repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',')\n"));
  repo.commit("feat: csv");
});
afterEach(() => repo.cleanup());

describe("CLI", () => {
  it("affiche l'aide et refuse les commandes inconnues", async () => {
    expect((await lr(repo.dir, "help")).out).toContain("lr <commande>");
    expect((await lr(repo.dir, "guide")).out).toContain("Agent relecteur");
    const bad = await lr(repo.dir, "nope");
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("Commande inconnue");
    expect((await lr(repo.dir, "comment", "src/csv.ts", "--bogus")).code).toBe(2);
  });

  it("joue une boucle complète entre deux agents", async () => {
    const opened = await lr(repo.dir, "open", "--base", "main", "--title", "Export CSV", "--as", "codex", "--json");
    expect(opened.code).toBe(0);
    const id = String(opened.json().id);

    // Relecteur : commente puis envoie.
    expect((await lr(repo.dir, "comment", id, "src/csv.ts:5", "--kind", "fix", "--body", "Pas d'échappement", "--as", "claude")).code).toBe(0);
    const sug = await lr(repo.dir, "comment", id, "src/csv.ts:6-7", "--suggestion", "line 6\nline 7!", "--as", "claude", "--json");
    expect(sug.json().kind).toBe("suggest");
    const sub = await lr(repo.dir, "submit", id, "--as", "claude", "--json");
    expect(sub.json().round.verdict).toBe("changes");

    // Auteur : la revue l'attend déjà, wait rend la main tout de suite.
    const waited = await lr(repo.dir, "wait", id, "--for", "round", "--as", "codex", "--json", "--timeout", "1");
    expect(waited.code).toBe(0);
    expect(waited.json().event).toBe("round");
    expect(waited.json().rounds[0].markdown).toContain("### T1 · L5 · À corriger (bloquant)");

    const fb = await lr(repo.dir, "feedback", id, "--as", "codex");
    expect(fb.out).toContain("Pas d'échappement");

    // L'auteur corrige, répond et envoie.
    repo.write("src/csv.ts", "// en-tête\n" + lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    repo.commit("fix: escape");
    expect((await lr(repo.dir, "reply", id, "T1", "--fixed", "--body", "Échappé", "--as", "codex")).code).toBe(0);
    expect((await lr(repo.dir, "reply", id, "T2", "--dispute", "--body", "Hors sujet", "--as", "codex")).code).toBe(0);
    expect((await lr(repo.dir, "submit", id, "--as", "codex")).code).toBe(0);

    // Le relecteur voit la réponse et la nouvelle révision.
    const w2 = await lr(repo.dir, "wait", id, "--as", "claude", "--json", "--timeout", "1");
    expect(w2.json().event).toBe("round");
    expect(w2.json().rounds[0].role).toBe("author");
    const threads = (await lr(repo.dir, "threads", id, "--as", "claude", "--json")).json();
    expect(threads.map((t: any) => [t.id, t.status, t.line, t.outdated])).toEqual([
      ["T1", "fixed", 6, true],
      ["T2", "disputed", 7, false],
    ]);
    const since = await lr(repo.dir, "diff", id, "--since-review", "--as", "claude");
    expect(since.out).toContain("+// en-tête");
    expect(since.out).not.toContain("+line 5 = join(',')");

    const show = (await lr(repo.dir, "show", id, "--as", "claude", "--json")).json();
    expect(show.summary.needsHuman).toMatch(/contesté/);
    expect(show.summary.revision).toBe(2);

    expect((await lr(repo.dir, "resolve", id, "T1", "--as", "claude")).code).toBe(0);
    expect((await lr(repo.dir, "submit", id, "--verdict", "approve", "--as", "claude")).code).toBe(0);
    const pr = await lr(repo.dir, "pr", id);
    expect(pr.code).toBe(1);
    expect(pr.err).toContain("contesté");

    // Un humain arbitre (identité git), puis la PR est possible.
    expect((await lr(repo.dir, "resolve", id, "T2", "--body", "OK, on garde."))).toMatchObject({ code: 0 });
    expect((await lr(repo.dir, "submit", id)).code).toBe(0);
    const dry = await lr(repo.dir, "pr", id, "--dry-run");
    expect(dry.code).toBe(0);
    expect(dry.out).toContain("gh pr create --base main --head feat/csv --title");
    expect(dry.out).toContain("approuvé par claude");
  });

  it("trouve la revue de la branche courante quand le numéro manque", async () => {
    await lr(repo.dir, "open", "--as", "codex");
    const c = await lr(repo.dir, "comment", "src/csv.ts:1", "--body", "x", "--as", "claude");
    expect(c.code).toBe(0);
    expect(c.out).toContain("lr submit 1");
    expect((await lr(repo.dir, "show")).out).toContain("#1 feat: csv");
    const list = (await lr(repo.dir, "list", "--json")).json();
    expect(list).toHaveLength(1);
  });

  it("ajoute le dépôt à la liste des projets à l'ouverture d'une revue", async () => {
    await lr(repo.dir, "open", "--as", "codex");
    const listed = new Projects(CONFIG_DIR).list().map((p) => p.path.toLowerCase());
    expect(listed).toContain(resolve(repo.dir).toLowerCase());
  });

  it("rend la main avec le code 124 quand rien n'arrive", async () => {
    await lr(repo.dir, "open", "--as", "codex");
    const w = await lr(repo.dir, "wait", "1", "--as", "codex", "--timeout", "0.3", "--interval", "0.1");
    expect(w.code).toBe(124);
  });

  it("refuse les durées mal écrites pour lr wait et les révisions invalides", async () => {
    await lr(repo.dir, "open", "--as", "codex");
    const w = await lr(repo.dir, "wait", "1", "--as", "codex", "--interval", "2s");
    expect(w.code).toBe(2);
    expect(w.err).toContain("--interval");
    expect((await lr(repo.dir, "wait", "1", "--as", "codex", "--timeout", "10m")).code).toBe(2);
    expect((await lr(repo.dir, "comment", "src/csv.ts:1", "--body", "x", "--revision", "0", "--as", "claude")).code).toBe(2);
    const ok = await lr(repo.dir, "comment", "src/csv.ts:1", "--body", "x", "--revision", "1", "--as", "claude", "--json");
    expect(ok.json().revision).toBe(1);
  });

  it("garde le guide de la CLI identique à docs/agents.md", () => {
    const doc = readFileSync(fileURLToPath(new URL("../docs/agents.md", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
    expect(GUIDE).toBe(doc);
  });
});

describe("CLI : manifeste et revue d'architecture", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lr-cli-manifest-"));
    mkdirSync(join(dir, "shots"));
    writeFileSync(join(dir, "shots", "csv.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const writeManifest = (data: unknown) => {
    const file = join(dir, "manifeste.json");
    writeFileSync(file, JSON.stringify(data));
    return file;
  };
  const manifest = {
    version: 1,
    summary: "Exporte la liste au format CSV.",
    attention: [{ level: "breaking", text: "Le séparateur passe à la virgule.", refs: ["csv"] }],
    media: [{ id: "export", title: "Bouton d'export", after: "shots/csv.png" }],
    components: [{ id: "csv", name: "Export CSV", status: "added", files: ["src/**"] }],
    diagrams: [{ id: "flow", title: "Export", nodes: [{ id: "Csv", label: "CSV", status: "added", component: "csv" }] }],
    symbols: [{ path: "src/csv.ts", name: "join", line: 5 }],
  };

  it("enregistre, affiche et valide le manifeste", async () => {
    await lr(repo.dir, "open", "--base", "main", "--as", "codex");
    const none = await lr(repo.dir, "describe", "--show", "--as", "codex");
    expect(none.code).toBe(1);
    expect(none.err).toContain("pas encore de manifeste");
    expect((await lr(repo.dir, "describe", "--as", "codex")).code).toBe(2);

    const res = await lr(repo.dir, "describe", "--file", writeManifest(manifest), "--as", "codex");
    expect(res.code).toBe(0);
    expect(res.out).toContain("Manifeste version 1 enregistré pour la revue #1 (révision 1)");
    expect(res.out).toContain("résumé, 1 point d'attention, 1 média, 1 composant, 1 schéma, 1 symbole");

    const shown = (await lr(repo.dir, "describe", "--show", "--as", "claude")).json();
    expect(shown.media[0].after).toMatch(/^[0-9a-f]{12}\.png$/);
    expect(shown.symbols[0]).toMatchObject({ endLine: 5, tests: [] });
    // Renvoyé tel quel, depuis un autre dossier : les identifiants de médias restent valables.
    const again = await lr(repo.dir, "describe", "1", "--file", writeManifest(shown), "--as", "codex", "--json");
    expect(again.json().version).toMatchObject({ n: 2, data: { media: [{ after: shown.media[0].after }] } });
    expect((await lr(repo.dir, "describe", "--show", "--json")).json().n).toBe(2);

    const bad = await lr(repo.dir, "describe", "--file", writeManifest({ ...manifest, version: 2, components: [{ id: "other" }] }), "--as", "codex");
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("Manifeste invalide (4 erreurs)");
    expect(bad.err).toContain("components[0].name");
    expect(bad.err).toContain("diagrams[0].nodes[0].component : composant inconnu");
    writeFileSync(join(dir, "broken.json"), "{ version: 1");
    expect((await lr(repo.dir, "describe", "--file", join(dir, "broken.json"))).err).toContain("JSON illisible");

    const show = await lr(repo.dir, "show", "--as", "claude");
    expect(show.out).toContain("Manifeste : version 2, révision 1");
    expect(show.out).toContain("Revue d'architecture : aucune demande");
    const json = (await lr(repo.dir, "show", "--json")).json();
    expect(json.manifest).toMatchObject({ version: 2, revision: 1, author: "codex", behind: 0 });
    expect(json.summary.architecture).toEqual({ state: "none", by: [] });
  });

  it("commente les blocs du manifeste et joue une revue d'architecture", async () => {
    await lr(repo.dir, "open", "--base", "main", "--as", "codex");
    expect((await lr(repo.dir, "describe", "--file", writeManifest(manifest), "--as", "codex")).code).toBe(0);
    const req = await lr(repo.dir, "submit", "--scope", "architecture", "--as", "codex");
    expect(req.out).toContain("codex : demande de revue d'architecture");
    expect(req.out).toContain("Revue d'architecture : demandée");

    const w = (await lr(repo.dir, "wait", "1", "--for", "round", "--as", "claude", "--json", "--timeout", "1")).json();
    expect(w.rounds[0].markdown).toContain("# Revue d'architecture #1");

    const c = await lr(repo.dir, "comment", "1", "@component:csv", "--kind", "fix", "--body", "Séparateur à garder", "--as", "claude");
    expect(c.code).toBe(0);
    expect(c.out).toContain("Brouillon T1 ajouté (À corriger, Composant « Export CSV »)");
    const n = await lr(repo.dir, "comment", "@node:flow/Csv", "--kind", "question", "--body", "Et l'encodage ?", "--as", "claude", "--json");
    expect(n.json().target).toEqual({ type: "node", diagram: "flow", id: "Csv" });
    expect((await lr(repo.dir, "comment", "@media:export", "--body", "Belle capture", "--kind", "praise", "--as", "claude")).code).toBe(0);
    expect((await lr(repo.dir, "comment", "@attention:0", "--body", "Annoncez-le", "--as", "claude")).code).toBe(0);
    expect((await lr(repo.dir, "comment", "@summary", "--body", "OK", "--kind", "nit", "--as", "claude")).code).toBe(0);

    const badTarget = await lr(repo.dir, "comment", "@file:x", "--body", "x", "--as", "claude");
    expect(badTarget.code).toBe(2);
    expect(badTarget.err).toContain("Cible invalide");
    expect((await lr(repo.dir, "comment", "@summary", "--body", "x", "--suggestion", "y", "--as", "claude")).code).toBe(2);
    expect((await lr(repo.dir, "comment", "@component:nope", "--body", "x", "--as", "claude")).err).toContain("absente du manifeste");

    const sub = await lr(repo.dir, "submit", "--scope", "architecture", "--as", "claude", "--json");
    expect(sub.json().round).toMatchObject({ scope: "architecture", verdict: "changes" });
    expect(sub.json().summary.architecture).toEqual({ state: "changes", by: ["claude"] });

    const threads = await lr(repo.dir, "threads", "--as", "codex");
    expect(threads.out).toContain("T1  ouvert    À corriger  Composant « Export CSV »");
    expect(threads.out).toContain("T2  ouvert    Question    Schéma « Export », nœud « CSV »");
    const tj = (await lr(repo.dir, "threads", "--as", "codex", "--json")).json();
    expect(tj[0]).toMatchObject({ id: "T1", target: { type: "component", id: "csv" }, label: "Composant « Export CSV »", path: "", line: 0 });

    const fb = await lr(repo.dir, "feedback", "--as", "codex");
    expect(fb.out.indexOf("## Vue d'ensemble")).toBeLessThan(fb.out.indexOf("## Architecture"));
    expect(fb.out).toContain("### T1 · Composant « Export CSV » · À corriger (bloquant)");

    await lr(repo.dir, "reply", "T1", "--fixed", "--body", "Séparateur gardé", "--as", "codex");
    await lr(repo.dir, "submit", "--scope", "architecture", "--as", "codex");
    await lr(repo.dir, "resolve", "1", "T1", "--as", "claude");
    await lr(repo.dir, "submit", "1", "--scope", "architecture", "--verdict", "approve", "--as", "claude");
    const show = (await lr(repo.dir, "show", "--json")).json();
    expect(show.summary).toMatchObject({ architecture: { state: "approved", by: ["claude"] }, readyForPr: false, round: 0 });
    expect((await lr(repo.dir, "show")).out).toContain("Revue d'architecture : approuvée par claude");
    expect((await lr(repo.dir, "submit", "--scope", "code", "--as", "claude")).err).toContain("Portée inconnue");

    const pr = await lr(repo.dir, "pr", "--dry-run", "--force");
    expect(pr.out).toContain("Exporte la liste au format CSV.\n\n### Points d'attention\n\n- **Rupture** : Le séparateur passe à la virgule. (`csv`)\n\n---\nRelu localement");
  });
});
