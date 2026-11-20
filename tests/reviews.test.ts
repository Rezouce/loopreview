import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "../src/core/model.ts";
import { ReviewError, Reviews, summarize } from "../src/core/reviews.ts";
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
  it("ouvre une revue, réutilise celle déjà ouverte et refuse une branche sans commit", () => {
    const { review, existing } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(existing).toBe(false);
    expect(review.title).toBe("feat: change");
    expect(review.revisions).toHaveLength(1);
    expect(reviews.open({ base: "main", head: "feat", author: codex }).existing).toBe(true);
    expect(() => reviews.open({ base: "feat", head: "main", author: codex })).toThrow(ReviewError);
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
    reviews.reply(review.id, t2.id, human, { action: "resolve", body: "On garde le nom." });
    reviews.submit(review.id, human, { verdict: "comment" });
    reviews.submit(review.id, claude, { verdict: "approve" });
    s = summarize(reviews.get(review.id));
    expect(s.approvedBy).toEqual(["claude"]);
    expect(s.readyForPr).toBe(true);
    expect(s.needsHuman).toBeNull();
    expect(() => reviews.submit(review.id, codex, { verdict: "approve", body: "x" })).toThrow(/propre revue/);
  });

  it("annule l'approbation après un nouveau commit et signale la limite de rounds", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex, maxRounds: 1 });
    reviews.addThread(review.id, claude, { path: "src/app.ts", start: 1, kind: "nit", body: "ok" });
    reviews.submit(review.id, claude, { verdict: "approve" });
    expect(summarize(reviews.get(review.id)).readyForPr).toBe(true);
    repo.write("src/new.ts", "export const y = 2\n");
    repo.commit("more");
    const s = summarize(reviews.get(review.id));
    expect(s.readyForPr).toBe(false);
    expect(s.needsHuman).toMatch(/limite de 1 rounds/);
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
    expect(md).toContain("lr reply 1 T<n> --fixed");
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
    reviews.submit(review.id, claude, { verdict: "approve" });
    reviews.submit(review.id, codex);
    reviews.reply(review.id, t.id, claude, { body: "Oui" });
    reviews.submit(review.id, claude);
    const s = summarize(reviews.get(review.id));
    expect(s.approvedBy).toEqual(["claude"]);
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
