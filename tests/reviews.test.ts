import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "../src/core/model.ts";
import { ManifestError, ReviewError, Reviews, summarize } from "../src/core/reviews.ts";
import { lines, makeRepo, type Repo } from "./helpers.ts";

const codex: Actor = { name: "codex", agent: true };
const claude: Actor = { name: "claude", agent: true };
const human: Actor = { name: "Humain Test", agent: false };

let repo: Repo;
let reviews: Reviews;

beforeEach(() => {
  repo = makeRepo();
  repo.write("src/app.ts", lines(30));
  repo.commit("init");
  repo.git("checkout", "-q", "-b", "feat");
  const content = lines(30).replace("line 10\n", "line 10 changed\nline 10b\n");
  repo.write("src/app.ts", content);
  repo.write("src/new.ts", "export const x = 1\n");
  repo.commit("feat: change");
  reviews = new Reviews(repo.dir);
});
afterEach(() => repo.cleanup());

describe("Reviews", () => {
  it("ouvre une revue, réutilise celle déjà ouverte et refuse une base identique", () => {
    const { review, existing } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(existing).toBe(false);
    expect(review.title).toBe("feat: change");
    expect(review.revisions).toHaveLength(1);
    expect(review.manifests).toEqual([]);
    expect(reviews.open({ base: "main", head: "feat", author: codex }).existing).toBe(true);
    expect(() => reviews.open({ base: "feat", head: "feat", author: codex })).toThrow(ReviewError);
  });

  it("ouvre une revue sur une branche sans commit, avec un diff vide", () => {
    repo.git("branch", "plan", "main");
    const { review } = reviews.open({ base: "main", head: "plan", author: codex });
    expect(review.title).toBe("plan");
    const v = reviews.view(review.id, codex);
    expect(v.files).toEqual([]);
    expect(v.commits).toEqual([]);
    expect(v.manifest).toBeNull();
    expect(v.summary.architecture).toEqual({ state: "none", by: [] });
  });

  it("lit les revues enregistrées avant le manifeste", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const file = join(reviews.store.reviewsDir, `${review.id}.json`);
    const { manifests: _, ...old } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(old));
    expect(reviews.get(review.id).manifests).toEqual([]);
    expect(reviews.view(review.id, codex).manifest).toBeNull();
  });

  it("garde les brouillons privés jusqu'à l'envoi", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, end: 11, kind: "fix", body: "Pourquoi ?" });
    expect(t.snippet.map((s) => s.text)).toEqual(["line 10 changed", "line 10b"]);
    expect(reviews.view(review.id, codex).threads).toHaveLength(0);
    expect(reviews.view(review.id, claude).drafts).toBe(1);
    const round = reviews.submit(review.id, claude);
    expect(round.verdict).toBe("changes");
    expect(round.role).toBe("reviewer");
    expect(reviews.view(review.id, codex).threads).toHaveLength(1);
    expect(() => reviews.submit(review.id, claude)).toThrow(/Rien à envoyer/);
  });

  it("valide les lignes et les chemins", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(() => reviews.addThread(review.id, claude, { path: "src/app.ts", start: 99, body: "x" })).toThrow(/Lignes invalides/);
    expect(() => reviews.addThread(review.id, claude, { path: "nope.ts", start: 1, body: "x" })).toThrow(/n'existe pas/);
    expect(() => reviews.addThread(review.id, claude, { path: "src/app.ts", start: 1, body: " " })).toThrow(/vide/);
  });

  it("crée une révision à chaque nouveau commit et reporte les fils", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const a = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: "Ligne stable" });
    const b = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, body: "Sera modifiée" });
    reviews.submit(review.id, claude);

    const content = "header\n" + lines(30).replace("line 10\n", "line 10 fixed\nline 10b\n");
    repo.write("src/app.ts", content);
    repo.commit("fix");

    const v = reviews.view(review.id, claude);
    expect(v.review.revisions).toHaveLength(2);
    const pa = v.threads.find((t) => t.id === a.id)!.pos;
    const pb = v.threads.find((t) => t.id === b.id)!.pos;
    expect(pa).toMatchObject({ start: 21, outdated: false, missing: false });
    expect(pb.outdated).toBe(true);
    expect(v.since).toEqual({ revision: 1, commits: 1 });
    const f = v.files.find((x) => x.path === "src/app.ts")!;
    expect(f.hasFresh).toBe(true);
    expect(f.fresh).toEqual([1, 11]);
    expect(v.files.find((x) => x.path === "src/new.ts")!.hasFresh).toBe(false);
  });

  it("enchaîne corrigé, contesté et arbitrage humain", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex, maxRounds: 2 });
    const t1 = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, kind: "fix", body: "Bug" });
    const t2 = reviews.addThread(review.id, claude, { path: "src/new.ts", start: 1, kind: "fix", body: "Renommer" });
    reviews.submit(review.id, claude, { verdict: "changes" });
    expect(summarize(reviews.get(review.id)).blocking).toBe(2);

    expect(reviews.inbox(reviews.get(review.id), codex).rounds).toHaveLength(1);
    reviews.reply(review.id, t1.id, codex, { action: "fixed", body: "Corrigé" });
    reviews.reply(review.id, t2.id, codex, { action: "dispute", body: "Le nom est imposé par l'API" });
    expect(() => reviews.reply(review.id, t2.id, codex, { action: "dispute" })).toThrow(/pourquoi/);
    const answer = reviews.submit(review.id, codex);
    expect(answer.role).toBe("author");
    expect(answer.commentRefs).toHaveLength(2);

    let s = summarize(reviews.get(review.id));
    expect(s.counts).toMatchObject({ fixed: 1, disputed: 1 });
    expect(s.needsHuman).toMatch(/contesté/);
    expect(reviews.inbox(reviews.get(review.id), codex).rounds).toHaveLength(0);
    expect(reviews.inbox(reviews.get(review.id), claude).rounds).toHaveLength(1);

    reviews.reply(review.id, t1.id, claude, { action: "resolve" });
    reviews.submit(review.id, claude, { verdict: "approve" });
    // Un agent sans clé n'est pas un reviewer de la revue : son approbation ne compte pas.
    s = summarize(reviews.get(review.id));
    expect(s).toMatchObject({ approvedBy: [], readyForPr: false });
    expect(s.notReady).toContain("aucun reviewer");
    // Revue créée depuis l'interface : l'humain arbitre et approuve.
    reviews.reply(review.id, t2.id, human, { action: "resolve", body: "On garde le nom." });
    reviews.submit(review.id, human, { verdict: "approve" });
    s = summarize(reviews.get(review.id));
    expect(s.approvedBy).toEqual(["Humain Test"]);
    expect(s.readyForPr).toBe(true);
    expect(s.needsHuman).toBeNull();
    expect(() => reviews.submit(review.id, codex, { verdict: "approve", body: "x" })).toThrow(/propre revue/);
  });

  it("annule l'approbation humaine après un nouveau commit", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex, maxRounds: 1 });
    reviews.addThread(review.id, human, { path: "src/app.ts", start: 1, kind: "suggest", body: "ok" });
    reviews.submit(review.id, human, { verdict: "approve" });
    expect(summarize(reviews.get(review.id)).readyForPr).toBe(true);
    repo.write("src/new.ts", "export const y = 2\n");
    repo.commit("more");
    const s = summarize(reviews.get(review.id));
    expect(s.readyForPr).toBe(false);
    expect(s.approvedBy).toEqual([]);
  });

  it("oublie « vu » quand le fichier change", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const f = reviews.view(review.id, human).files.find((x) => x.path === "src/new.ts")!;
    reviews.setViewed(review.id, human, f.path, f.newBlob);
    expect(reviews.view(review.id, human).files.find((x) => x.path === "src/new.ts")!.viewed).toBe(true);
    repo.write("src/new.ts", "export const x = 2\n");
    repo.commit("change new");
    expect(reviews.view(review.id, human).files.find((x) => x.path === "src/new.ts")!.viewed).toBe(false);
  });

  it("produit un message Markdown avec extrait, suggestion et consignes", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    reviews.addThread(review.id, claude, { path: "src/new.ts", start: 1, kind: "suggest", body: "Plus explicite", suggestion: "export const answer = 1" });
    const md = reviews.preview(review.id, claude, "changes", "Deux remarques.");
    expect(md).toContain("# Revue locale #1");
    expect(md).toContain("## src/new.ts");
    expect(md).toContain("### T1 · L1 · Suggestion");
    expect(md).toContain("```ts\nexport const x = 1\n```");
    expect(md).toContain("export const answer = 1");
    expect(md).toContain("`lr publish --key <votre clé> --file reponse.json` avec `replies`");
  });

  it("supporte les écritures concurrentes sans perte", async () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const other = new Reviews(repo.dir);
    for (let i = 1; i <= 10; i++) {
      (i % 2 ? reviews : other).addThread(review.id, claude, { path: "src/app.ts", start: i, body: `n${i}` });
    }
    expect(reviews.get(review.id).threads).toHaveLength(10);
    expect(new Set(reviews.get(review.id).threads.map((t) => t.id)).size).toBe(10);
  });

  it("ancre un commentaire sur la révision affichée quand un commit arrive pendant la saisie", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    // L'auteur ajoute 10 lignes en tête pendant que le relecteur lit la révision 1.
    repo.write("src/app.ts", lines(10, "head") + lines(30).replace("line 10\n", "line 10 changed\nline 10b\n"));
    repo.commit("more");
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: "Cette ligne", revision: 1 });
    expect(t.revision).toBe(1);
    expect(t.snippet).toEqual([{ line: 20, text: "line 19" }]);
    const pos = reviews.view(review.id, claude).threads[0]!.pos;
    expect(pos).toMatchObject({ start: 30, outdated: false, missing: false });
    expect(reviews.fileLines(review.id, "src/app.ts", "new", 1)[19]).toBe("line 19");
    expect(() => reviews.addThread(review.id, claude, { path: "src/app.ts", start: 1, body: "x", revision: 9 })).toThrow(/Révision inconnue/);
  });

  it("annule le changement de statut quand on supprime la réponse en brouillon", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, body: "À revoir" });
    reviews.submit(review.id, claude);
    const { comment } = reviews.reply(review.id, t.id, codex, { action: "dispute", body: "Non" });
    expect(reviews.get(review.id).threads[0]!.status).toBe("disputed");
    reviews.deleteComment(review.id, t.id, comment.id, codex);
    expect(reviews.get(review.id).threads[0]!.status).toBe("open");
    expect(summarize(reviews.get(review.id)).needsHuman).toBeNull();
  });

  it("rétablit le statut d'origine quand on supprime deux actions en brouillon, la plus ancienne d'abord", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, body: "À revoir" });
    reviews.submit(review.id, claude);
    const fixed = reviews.reply(review.id, t.id, codex, { action: "fixed" }).comment;
    const disputed = reviews.reply(review.id, t.id, codex, { action: "dispute", body: "Finalement non" }).comment;
    reviews.deleteComment(review.id, t.id, fixed.id, codex);
    expect(reviews.get(review.id).threads[0]!.status).toBe("disputed");
    reviews.deleteComment(review.id, t.id, disputed.id, codex);
    expect(reviews.get(review.id).threads[0]!.status).toBe("open");
  });

  it("donne aux agents les lignes et le chemin de la révision du message", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    // Commentaire écrit sur la révision 1, envoyé alors que la révision 2 a décalé le code de 10 lignes.
    repo.write("src/app.ts", lines(10, "head") + lines(30).replace("line 10\n", "line 10 changed\nline 10b\n"));
    repo.commit("more");
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: "Ici", suggestion: "line 19!", revision: 1 });
    expect(reviews.preview(review.id, claude)).toContain("### T1 · L30 · Suggestion");
    const round = reviews.submit(review.id, claude);
    const md = reviews.roundFeedback(review.id, round.id);
    expect(md).toContain("### T1 · L30 · Suggestion");
    expect(md).toContain("(remplace L30)");

    // Après un renommage, la réponse de l'auteur est rangée sous le nouveau chemin.
    repo.git("mv", "src/app.ts", "src/main.ts");
    repo.commit("rename");
    reviews.reply(review.id, t.id, codex, { body: "Vu" });
    const answer = reviews.submit(review.id, codex);
    const md2 = reviews.roundFeedback(review.id, answer.id);
    expect(md2).toContain("## src/main.ts");
    expect(md2).not.toContain("## src/app.ts");
  });

  it("garde dans la boîte de réception une revue arrivée pendant que l'auteur travaillait", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, body: "À revoir" });
    reviews.submit(review.id, claude);
    // L'agent auteur reçoit la revue de claude…
    const first = reviews.inbox(reviews.get(review.id), codex).rounds;
    expect(first.map((x) => x.author.name)).toEqual(["claude"]);
    reviews.markDelivered(review.id, codex, first);
    // …pendant qu'il corrige, un humain envoie une autre revue.
    reviews.addThread(review.id, human, { path: "src/app.ts", start: 20, kind: "fix", body: "Bloquant" });
    reviews.submit(review.id, human);
    reviews.reply(review.id, t.id, codex, { body: "Corrigé" });
    reviews.submit(review.id, codex);
    const left = reviews.inbox(reviews.get(review.id), codex).rounds;
    expect(left.map((x) => x.author.name)).toEqual(["Humain Test"]);
  });

  it("ne retire pas une approbation quand le relecteur envoie ensuite un simple commentaire", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const t = reviews.addThread(review.id, codex, { path: "src/app.ts", start: 1, kind: "question", body: "OK pour toi ?" });
    reviews.submit(review.id, human, { verdict: "approve" });
    reviews.submit(review.id, codex);
    reviews.reply(review.id, t.id, human, { body: "Oui" });
    reviews.submit(review.id, human);
    const s = summarize(reviews.get(review.id));
    expect(s.approvedBy).toEqual(["Humain Test"]);
    expect(s.readyForPr).toBe(true);
  });

  it("suit un fil quand le fichier est renommé", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: "Ici" });
    reviews.submit(review.id, claude);
    repo.git("mv", "src/app.ts", "src/main.ts");
    repo.commit("rename");
    const t = reviews.view(review.id, claude).threads[0]!;
    expect(t.pos).toMatchObject({ path: "src/main.ts", start: 20, outdated: false, missing: false });
  });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

/** Manifeste de la branche feat de ces tests (src/app.ts a 31 lignes). */
const manifestOf = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  review: "code",
  summary: "Change une ligne de l'application.",
  attention: [{ level: "unsure", text: "Pas sûr du nom." }],
  components: [
    { id: "app", name: "Application", status: "modified", files: ["src/app.ts"] },
    { id: "new", name: "Nouveau module", status: "added", files: ["src/new.ts"] },
  ],
  diagrams: [{ id: "flow", title: "Flux", nodes: [{ id: "App", status: "modified", component: "app" }] }],
  symbols: [{ path: "src/app.ts", name: "main", line: 20, endLine: 22, tests: [{ path: "src/new.ts", name: "x vaut 1", line: 1 }] }],
  ...extra,
});

describe("Manifeste", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lr-describe-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("enregistre une version par lr describe, avec les médias copiés dans le stockage", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    mkdirSync(join(dir, "shots"));
    writeFileSync(join(dir, "shots", "after.png"), PNG);
    const media = [{ id: "home", title: "Accueil", after: "shots/after.png" }];
    const { version, warnings } = reviews.describe(review.id, codex, manifestOf({ media }), dir);
    expect(warnings).toEqual([]);
    expect(version).toMatchObject({ n: 1, revision: 1, author: codex });
    const id = version.data.media![0]!.after!;
    expect(id).toMatch(/^[0-9a-f]{12}\.png$/);
    expect(readFileSync(reviews.mediaFile(review.id, id))).toEqual(PNG);
    expect(existsSync(join(reviews.store.dir, "media", String(review.id), id))).toBe(true);

    // Le manifeste renvoyé tel quel (lr describe --show) garde ses médias.
    const again = reviews.describe(review.id, codex, reviews.manifest(review.id)!.data, tmpdir());
    expect(again.version.n).toBe(2);
    expect(again.version.data.media![0]!.after).toBe(id);
    expect(reviews.get(review.id).manifests).toHaveLength(2);
    expect(() => reviews.mediaFile(review.id, "../1.json")).toThrow(/invalide/);
    expect(() => reviews.mediaFile(review.id, "000000000000.png")).toThrow(/introuvable/);
  });

  it("refuse un manifeste invalide sans rien enregistrer et liste toutes les erreurs", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const bad = manifestOf({
      version: 2,
      media: [{ id: "m", title: "M", before: "absent.png" }],
      symbols: [{ path: "src/app.ts", name: "main", line: 31, endLine: 40 }],
    });
    let err: ManifestError | undefined;
    try {
      reviews.describe(review.id, codex, bad, dir);
    } catch (e) {
      err = e as ManifestError;
    }
    expect(err).toBeInstanceOf(ManifestError);
    expect(err!.errors.map((x) => x.path)).toEqual(["version", "media[0].before", "symbols[0].endLine"]);
    expect(err!.message).toContain("symbols[0].endLine : au-delà de la fin de src/app.ts (31 lignes)");
    expect(reviews.manifest(review.id)).toBeNull();
  });

  it("reporte les lignes des symboles et signale les composants modifiés depuis la description", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    reviews.describe(review.id, codex, manifestOf(), dir);
    let m = reviews.view(review.id, claude).manifest!;
    expect(m).toMatchObject({ behind: 0, versions: 1, changedComponents: [] });
    expect(m.symbols).toEqual([
      { path: "src/app.ts", start: 20, end: 22, outdated: false, tests: [{ path: "src/new.ts", start: 1, end: 1, outdated: false }] },
    ]);

    repo.write("src/app.ts", "header\n" + lines(30).replace("line 10\n", "line 10 changed\nline 10b\n"));
    repo.commit("header");
    m = reviews.view(review.id, claude).manifest!;
    expect(m).toMatchObject({ behind: 1, changedComponents: ["app"] });
    expect(m.symbols[0]).toMatchObject({ start: 21, end: 23, outdated: false });

    repo.write("src/app.ts", "header\n" + lines(30).replace("line 10\n", "line 10 changed\nline 10b\n").replace("line 20\n", "line 20 bis\n"));
    repo.git("mv", "src/new.ts", "src/renamed.ts");
    repo.commit("touch symbol");
    m = reviews.view(review.id, claude).manifest!;
    expect(m.behind).toBe(2);
    expect(m.changedComponents).toEqual(["app", "new"]);
    expect(m.symbols[0]).toMatchObject({ start: 21, end: 23, outdated: true });
    expect(m.symbols[0]!.tests[0]).toMatchObject({ path: "src/renamed.ts", start: 1, outdated: false });
  });

  it("range les fichiers de la vue par composant et masque les tests couverts par des tests déclarés", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(reviews.view(review.id, claude)).toMatchObject({ codeGroups: null, hiddenTests: [] });
    // src/new.ts (une ligne ajoutée) est entièrement dans le test déclaré de « main » : lu depuis ce symbole.
    // « main » est sur les lignes modifiées de src/app.ts, sinon sa pastille ne s'afficherait pas.
    const symbols = [{ path: "src/app.ts", name: "main", line: 10, endLine: 12, tests: [{ path: "src/new.ts", name: "x vaut 1", line: 1 }] }];
    reviews.describe(review.id, codex, manifestOf({ symbols }), dir);
    let v = reviews.view(review.id, claude);
    expect(v.codeGroups).toEqual([{ id: "app", files: ["src/app.ts"] }]);
    expect(v.hiddenTests).toEqual(["src/new.ts"]);

    // Une ligne ajoutée hors du test déclaré : le test n'est plus rattaché, il passe hors composants.
    repo.write("src/new.ts", "export const x = 1\nexport const y = 2\n");
    repo.write("config.json", "{}\n");
    repo.commit("more");
    v = reviews.view(review.id, claude);
    expect(v.codeGroups).toEqual([
      { id: "app", files: ["src/app.ts"] },
      { id: null, files: ["config.json", "src/new.ts"] },
    ]);
    expect(v.hiddenTests).toEqual([]);

    // Sans composant, pas de regroupement.
    reviews.describe(review.id, codex, manifestOf({ components: undefined, diagrams: undefined }), dir);
    expect(reviews.view(review.id, claude)).toMatchObject({ codeGroups: null, hiddenTests: [] });
  });

  it("crée des fils ciblés, signale ceux dont la cible a disparu et les range à part dans le message", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(() => reviews.addThread(review.id, claude, { target: { type: "summary" }, body: "x" })).toThrow(/pas de manifeste/);
    reviews.describe(review.id, codex, manifestOf(), dir);
    const comp = reviews.addThread(review.id, claude, { target: { type: "component", id: "new" }, kind: "question", body: "Utile ?" });
    expect(comp).toMatchObject({ path: "", start: 0, end: 0, sha: "", snippet: [], target: { type: "component", id: "new" }, kind: "question" });
    reviews.addThread(review.id, claude, { target: { type: "node", diagram: "flow", id: "App" }, body: "Le flux est faux" });
    reviews.addThread(review.id, claude, { target: { type: "attention", index: 0 }, kind: "suggest", body: "Nom OK" });
    reviews.addThread(review.id, claude, { target: { type: "summary" }, kind: "question", body: "Clair" });
    reviews.addThread(review.id, claude, { path: "src/app.ts", start: 1, kind: "suggest", body: "Ligne" });
    // « Détail » et « Bien vu » ne se créent plus : ils n'apportaient rien de plus à l'agent qu'une suggestion.
    expect(() => reviews.addThread(review.id, claude, { path: "src/app.ts", start: 1, kind: "nit", body: "x" })).toThrow(/Type inconnu : nit/);
    expect(() => reviews.addThread(review.id, claude, { target: { type: "summary" }, kind: "praise", body: "x" })).toThrow(/Type inconnu : praise/);
    expect(() => reviews.addThread(review.id, claude, { target: { type: "component", id: "nope" }, body: "x" })).toThrow(/absente/);
    expect(() => reviews.addThread(review.id, claude, { target: { type: "attention", index: 3 }, body: "x" })).toThrow(/absente/);
    expect(() => reviews.addThread(review.id, claude, { target: { type: "bogus" } as never, body: "x" })).toThrow(/Cible invalide/);
    expect(() => reviews.addThread(review.id, claude, { target: { type: "summary" }, body: "x", suggestion: "y" })).toThrow(/code/);

    const md = reviews.preview(review.id, claude, "changes");
    const order = ["## Vue d'ensemble", "### T4 · Résumé · Question", "### T3 · Point d'attention 0 (incertain) : Pas sûr du nom. · Suggestion",
      "## Architecture", "### T1 · Composant « Nouveau module » · Question", "### T2 · Schéma « Flux », nœud « App » · À corriger (bloquant)",
      "## src/app.ts", "### T5 · L1 · Suggestion"];
    const at = order.map((s) => md.indexOf(s));
    expect(at.every((x) => x >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const round = reviews.submit(review.id, claude);
    expect(summarize(reviews.get(review.id)).blocking).toBe(1);

    // Un manifeste sans le composant « new » rend son fil « absent ».
    reviews.describe(review.id, codex, manifestOf({ components: [{ id: "app", name: "Application", status: "modified" }] }), dir);
    const pos = (tid: number) => reviews.view(review.id, codex).threads.find((t) => t.id === tid)!.pos;
    expect(pos(comp.id)).toMatchObject({ path: "", start: 0, missing: true, outdated: false });
    expect(pos(2).missing).toBe(false);
    reviews.reply(review.id, comp.id, codex, { body: "Retiré" });
    const answer = reviews.submit(review.id, codex);
    expect(reviews.roundFeedback(review.id, answer.id)).toContain("### T1 · Composant new (absent du manifeste courant) · Réponse (fil de claude)");
    expect(reviews.roundFeedback(review.id, round.id)).toContain("# Revue locale #1");
  });

  it("calcule l'état de la revue d'architecture sans toucher à la boucle du code", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex, maxRounds: 1 });
    expect(() => reviews.submit(review.id, codex, { scope: "architecture" })).toThrow(/manifeste/);
    expect(() => reviews.submit(review.id, codex, { scope: "nope" as never })).toThrow(/Portée inconnue/);
    reviews.describe(review.id, codex, manifestOf(), dir);
    const arch = () => summarize(reviews.get(review.id)).architecture;

    const request = reviews.submit(review.id, codex, { scope: "architecture", body: "Avant de coder la suite" });
    expect(request).toMatchObject({ role: "author", scope: "architecture", verdict: "comment" });
    expect(arch()).toEqual({ state: "requested", by: [] });
    expect(summarize(reviews.get(review.id)).lastActivity).toBe("codex : demande de revue d'architecture");

    // Le relecteur reçoit la demande comme un autre round, avec son en-tête.
    const inbox = reviews.inbox(reviews.get(review.id), claude).rounds;
    expect(inbox.map((x) => x.id)).toEqual([request.id]);
    const md = reviews.roundFeedback(review.id, request.id);
    expect(md).toContain("# Revue d'architecture #1");
    expect(md).toContain("demande de revue d'architecture");
    expect(md).toContain("Pour relire (reviewer) : lisez le manifeste");

    reviews.addThread(review.id, claude, { target: { type: "component", id: "app" }, body: "À découper" });
    const changes = reviews.submit(review.id, claude, { scope: "architecture" });
    expect(changes.verdict).toBe("changes");
    expect(arch()).toEqual({ state: "changes", by: ["claude"] });
    expect(reviews.roundFeedback(review.id, changes.id)).toContain("et le `manifest` corrigé");
    reviews.submit(review.id, human, { scope: "architecture", verdict: "approve" });
    expect(arch()).toEqual({ state: "changes", by: ["claude"] });

    // Une nouvelle demande repart de zéro.
    reviews.submit(review.id, codex, { scope: "architecture" });
    expect(arch().state).toBe("requested");
    reviews.submit(review.id, claude, { scope: "architecture", verdict: "approve" });
    reviews.submit(review.id, human, { scope: "architecture", verdict: "comment", body: "RAS" });
    expect(arch()).toEqual({ state: "approved", by: ["claude"] });

    // Une approbation d'architecture ne rend pas la revue prête pour la PR.
    const s = summarize(reviews.get(review.id));
    expect(s).toMatchObject({ round: 0, needsHuman: null, readyForPr: false, approvedBy: [] });
  });
});
