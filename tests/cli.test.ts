import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolve } from "node:path";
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
});
