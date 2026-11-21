import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agents, PublishError, type CreateResult } from "../src/core/agents.ts";
import { buildContext } from "../src/core/context.ts";
import { KEY, parseNotify, type KeyRef } from "../src/core/keys.ts";
import type { Actor, Notify } from "../src/core/model.ts";
import { ReviewError, Reviews } from "../src/core/reviews.ts";
import { exportReview, mergeInto, type Snapshot } from "../src/core/sync.ts";
import { lines, makeRepo, type Repo } from "./helpers.ts";

const notify: Notify = { kind: "url", url: "http://127.0.0.1:9/hook" };
const human: Actor = { name: "Humain Test", agent: false };
const manifest = {
  version: 1,
  review: "code",
  summary: "Exporte la liste en CSV.",
  components: [{ id: "csv", name: "Export CSV", status: "added", files: ["src/**"] }],
};

let repo: Repo;
let scratch: string;
let reviews: Reviews;
let agents: Agents;

beforeEach(() => {
  repo = makeRepo();
  repo.write("src/csv.ts", lines(20));
  repo.commit("init");
  repo.git("checkout", "-q", "-b", "feat/csv");
  repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',')\n"));
  repo.commit("feat: csv");
  scratch = mkdtempSync(join(tmpdir(), "lr-agents-"));
  reviews = new Reviews(repo.dir);
  agents = new Agents(reviews);
});
afterEach(() => {
  repo.cleanup();
  rmSync(scratch, { recursive: true, force: true });
});

const create = (payload: unknown = { title: "Export CSV", manifest }): CreateResult => agents.create({ payload, baseDir: scratch, notify });
const ownerRef = (c: CreateResult) => agents.key(c.key);
const join_ = (c: CreateResult, name?: string) => agents.startReviewing(c.review.uid, { kind: "owner" }, name);
const fresh = (ref: KeyRef) => agents.key(ref.key);
const publish = (ref: KeyRef, payload: unknown, opts: { branch?: string } = {}) => agents.publish(fresh(ref), payload, scratch, opts);
const summary = (ref: KeyRef) => reviews.summary(reviews.get(ref.review.id));

/** Les erreurs d'une publication refusée, avec leur chemin JSON. */
function issues(fn: () => unknown): { path: string; message: string }[] {
  try {
    fn();
  } catch (e) {
    if (e instanceof PublishError) return e.errors;
    throw e;
  }
  throw new Error("publication acceptée");
}

function refused(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof ReviewError) return e.message;
    throw e;
  }
  throw new Error("commande acceptée");
}

describe("clés et contacts", () => {
  it("donne des clés au bon format, enregistrées dans local.json avec le contact", () => {
    const c = create();
    expect(c.key).toMatch(KEY);
    expect(c.key.startsWith(`${c.review.uid}.${c.participant.pid}.`)).toBe(true);
    const local = JSON.parse(readFileSync(reviews.store.localFile, "utf8"));
    expect(local.keys[c.key]).toEqual({ review: c.review.uid, pid: c.participant.pid, notify, delivery: { lastOk: null, lastError: null } });
    expect(c.review.participants).toEqual([expect.objectContaining({ role: "owner", name: "owner", agent: true, pid: c.participant.pid })]);
    // La revue ne contient jamais la clé ni le contact.
    expect(readFileSync(join(reviews.store.reviewsDir, `${c.review.id}.json`), "utf8")).not.toContain(c.key.split(".")[2]);
    expect(readFileSync(join(reviews.store.reviewsDir, `${c.review.id}.json`), "utf8")).not.toContain("127.0.0.1:9");
  });

  it("refuse une clé invalide, inconnue ici, incohérente ou d'une autre revue", () => {
    const c = create();
    expect(refused(() => agents.key(undefined))).toContain("--key est requis");
    expect(refused(() => agents.key("abc"))).toContain("Clé invalide");
    expect(refused(() => agents.key(`${c.review.uid}.${c.participant.pid}.aaaaaaaaaa`))).toBe(
      "Clé inconnue ici : elle a été créée sur une autre machine ou dans un autre dépôt.",
    );
    // Seconde revue, sur une autre branche.
    repo.git("checkout", "-q", "-b", "feat/b", "main");
    repo.write("b.ts", "b\n");
    repo.commit("b");
    const other = create({ title: "B", manifest });
    reviews.store.updateLocal((d) => {
      // Une entrée qui associe la revue A au participant de la revue B.
      d.keys[`${c.review.uid}.${other.participant.pid}.bbbbbbbbbb`] = { review: c.review.uid, pid: other.participant.pid, notify, delivery: { lastOk: null, lastError: null } };
      d.keys[`${c.review.uid}.${c.participant.pid}.cccccccccc`] = { review: other.review.uid, pid: c.participant.pid, notify, delivery: { lastOk: null, lastError: null } };
    });
    expect(refused(() => agents.key(`${c.review.uid}.${other.participant.pid}.bbbbbbbbbb`))).toContain("Clé d'une autre revue");
    expect(refused(() => agents.key(`${c.review.uid}.${c.participant.pid}.cccccccccc`))).toContain("Clé incohérente");
    // Chaque clé désigne sa revue : celle de B ne publie jamais dans A.
    expect(agents.key(other.key).review.id).toBe(other.review.id);
  });

  it("lit les contacts url:, cmd: et owner, et refuse le reste", () => {
    expect(parseNotify("url:https://example.invalid/x", "owner")).toEqual({ kind: "url", url: "https://example.invalid/x" });
    expect(parseNotify(" cmd:notify-send {message} ", "reviewer")).toEqual({ kind: "cmd", command: "notify-send {message}" });
    expect(parseNotify("owner", "reviewer")).toEqual({ kind: "owner" });
    expect(() => parseNotify("owner", "owner")).toThrow(/réservé aux reviewers/);
    expect(() => parseNotify(undefined, "owner")).toThrow(/--notify est requis/);
    expect(() => parseNotify("none", "reviewer")).toThrow(/n'existe pas/);
    expect(() => parseNotify("url:ftp://x", "owner")).toThrow(/http/);
    expect(() => parseNotify("cmd:", "owner")).toThrow(/commande/);
    expect(() => parseNotify("mail:x", "owner")).toThrow(/invalide/);
  });

  it("déduit le rôle de la clé et refuse les champs de l'autre rôle", () => {
    const c = create();
    const r = join_(c);
    expect(issues(() => publish(ownerRef(c), { verdict: "approve", publication: 1, message: "x" }))).toEqual([
      { path: "verdict", message: "réservé aux reviewers, cette clé est celle de l'owner" },
      { path: "publication", message: "réservé aux reviewers, cette clé est celle de l'owner" },
    ]);
    expect(issues(() => publish(r, { publication: 1, verdict: "approve", manifest, message: "x" }))).toEqual([
      { path: "manifest", message: "réservé à l'owner, cette clé est celle d'un reviewer" },
      { path: "message", message: "réservé à l'owner, cette clé est celle d'un reviewer" },
    ]);
    expect(issues(() => publish(ownerRef(c), { title: "x", bogus: 1 })).map((e) => e.path)).toEqual(["title", "bogus"]);
  });
});

describe("lr publish : création", () => {
  it("crée la revue de la branche courante avec la base par défaut et la première publication", () => {
    const c = create({ title: " Export CSV ", description: "Pourquoi.", manifest });
    expect(c.baseDefaulted).toBe(true);
    const r = c.review;
    expect(r).toMatchObject({ title: "Export CSV", description: "Pourquoi.", head: "feat/csv", base: "main", author: { name: "owner", agent: true, pid: c.participant.pid } });
    expect(r.manifests).toHaveLength(1);
    expect(r.rounds).toEqual([expect.objectContaining({ role: "author", revision: 1, author: { name: "owner", agent: true, pid: c.participant.pid } })]);
    expect(summary(ownerRef(c))).toMatchObject({ round: 1, published: 1, unpublishedCommits: 0, readyForPr: false, owner: { name: "owner" } });
  });

  it("refuse un HEAD détaché, la branche de base et une revue déjà ouverte", () => {
    repo.git("checkout", "-q", "--detach");
    expect(refused(() => create())).toContain("HEAD est détaché");
    repo.git("checkout", "-q", "main");
    expect(refused(() => create())).toContain("Vous êtes sur main, qui est la base");
    repo.git("checkout", "-q", "feat/csv");
    const c = create();
    const msg = refused(() => create());
    expect(msg).toContain(`Une revue est déjà ouverte sur feat/csv : #${c.review.id} (uid ${c.review.uid})`);
    expect(msg).toContain("Utilisez la clé de son owner");
  });

  it("liste toutes les erreurs sans rien enregistrer", () => {
    const errs = issues(() => create({ base: "nope", manifest: { version: 1, summary: 3 }, replies: [], verdict: "approve" }));
    expect(errs.map((e) => e.path)).toEqual(["replies", "verdict", "title", "base", "manifest.review", "manifest.summary"]);
    expect(reviews.list()).toEqual([]);
    expect(reviews.store.readLocal().keys).toEqual({});
  });
});

describe("type de revue", () => {
  it("refuse les symboles d'une revue d'architecture et une revue du code sans commit", () => {
    expect(issues(() => create({ title: "x", manifest: { ...manifest, review: "architecture", symbols: [] } })).map((e) => e.path)).toEqual(["manifest.symbols"]);
    repo.git("checkout", "-q", "-b", "plan", "main");
    const errs = issues(() => create({ title: "Plan", manifest }));
    expect(errs).toEqual([{ path: "manifest.review", message: expect.stringContaining("aucun commit par rapport à main") }]);
    // Une revue d'architecture se fait avant le code ; la publication garde sa portée.
    const c = create({ title: "Plan", manifest: { ...manifest, review: "architecture" } });
    expect(c.review.rounds[0]!.scope).toBe("architecture");
    expect(summary(ownerRef(c)).notReady).toContain("revue d'architecture");
  });
});

describe("lr publish : owner", () => {
  it("refuse de ne rien publier et publie des commits seuls", () => {
    const c = create();
    const o = ownerRef(c);
    expect(refused(() => publish(o, {}))).toContain("Rien à publier");
    repo.write("src/csv.ts", "// en-tête\n" + lines(20).replace("line 5\n", "line 5 = join(',')\n"));
    repo.commit("header");
    expect(summary(o).unpublishedCommits).toBe(1);
    const res = publish(o, {});
    expect(res.role).toBe("owner");
    expect(res.round).toMatchObject({ role: "author", revision: 2 });
    expect(summary(o)).toMatchObject({ round: 2, published: 2, unpublishedCommits: 0 });
  });

  it("refuse une autre branche sans --branch et la rattache avec", () => {
    const c = create();
    repo.git("checkout", "-q", "-b", "feat/b");
    repo.write("src/csv.ts", lines(21));
    repo.commit("b");
    expect(refused(() => publish(ownerRef(c), {}))).toBe("La revue suit feat/csv, vous êtes sur feat/b : relancez avec --branch feat/b pour la rattacher.");
    expect(refused(() => publish(ownerRef(c), {}, { branch: "feat/csv" }))).toContain("vous êtes sur feat/b");
    const res = publish(ownerRef(c), { message: "Branche renommée." }, { branch: "feat/b" });
    expect(res).toMatchObject({ role: "owner", linked: "feat/b" });
    expect(reviews.get(c.review.id)).toMatchObject({ head: "feat/b" });
    expect(res.round.revision).toBe(2);
  });

  it("arrête à la limite de publications sans revue prête", () => {
    const c = create();
    reviews.update(c.review.id, { maxRounds: 2 });
    publish(ownerRef(c), { manifest: { ...manifest, summary: "v2" } });
    expect(refused(() => publish(ownerRef(c), { manifest }))).toBe("Limite de 2 publications atteinte : l'humain doit trancher dans l'interface (lr serve).");
    expect(summary(ownerRef(c)).needsHuman).toBe("limite de 2 publications atteinte");
  });

  it("répond aux fils : fixed avec le commit, dispute avec la raison, simple réponse", () => {
    const c = create();
    const r = join_(c);
    publish(r, {
      publication: 1,
      verdict: "changes",
      comments: [
        { path: "src/csv.ts", line: 5, kind: "fix", body: "Pas d'échappement." },
        { path: "src/csv.ts", line: 6, kind: "suggest", body: "Plus court." },
        { target: "@summary", kind: "question", body: "Et l'encodage ?" },
      ],
    });
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    const fix = repo.commit("fix");
    const errs = issues(() =>
      publish(ownerRef(c), {
        replies: [
          { thread: "T1", action: "resolve" },
          { thread: "T9", body: "x" },
          { thread: "T2", action: "dispute" },
          { thread: "T3", commit: "abc" },
          { thread: "T2", action: "fixed", commit: "0000000" },
        ],
      }),
    );
    expect(errs.map((e) => e.path)).toEqual([
      "replies[0].action", "replies[0].body", "replies[1].thread", "replies[2].body", "replies[3].body", "replies[3].commit", "replies[4].thread", "replies[4].commit",
    ]);
    expect(errs[0]!.message).toContain("réservé aux reviewers");

    const res = publish(ownerRef(c), {
      replies: [
        { thread: "T1", action: "fixed", commit: fix.slice(0, 7), body: "Échappé." },
        { thread: "T2", action: "dispute", body: "Lisible ainsi." },
        { thread: "T3", body: "UTF-8." },
      ],
      message: "Corrections.",
    });
    expect(res).toMatchObject({ role: "owner", replies: 3 });
    const rv = reviews.get(c.review.id);
    expect(rv.threads.map((t) => [t.id, t.status])).toEqual([[1, "fixed"], [2, "disputed"], [3, "open"]]);
    expect(rv.threads[0]!.comments[1]).toMatchObject({ action: "fixed", fixedIn: fix, draft: false, author: { pid: c.participant.pid } });
    expect(rv.rounds.at(-1)).toMatchObject({ role: "author", body: "Corrections.", revision: 2 });
    expect(summary(ownerRef(c)).needsHuman).toBe("1 fil contesté à arbitrer");
  });
});

describe("lr publish : reviewer", () => {
  it("ancre les commentaires sur la révision publiée relue et les reporte après une publication", () => {
    const c = create();
    const r = join_(c);
    // L'owner ajoute dix lignes en tête et publie pendant que le reviewer lit la révision 1.
    repo.write("src/csv.ts", lines(10, "head") + lines(20).replace("line 5\n", "line 5 = join(',')\n"));
    repo.commit("head");
    publish(ownerRef(c), { message: "En-tête." });
    const res = publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Échapper." }] });
    expect(res.role).toBe("reviewer");
    const t = reviews.get(c.review.id).threads[0]!;
    expect(t).toMatchObject({ revision: 1, start: 5, draft: false, author: { pid: r.participant.pid } });
    expect(t.snippet).toEqual([{ line: 5, text: "line 5 = join(',')" }]);
    const ctx = buildContext(reviews, fresh(r)).data;
    expect(ctx.threads[0]).toMatchObject({ id: "T1", path: "src/csv.ts", line: 15, endLine: 15, outdated: false });
    // Un verdict sur une révision ancienne ne vaut pas pour la dernière publication.
    expect(summary(r).reviewers[0]).toMatchObject({ name: "reviewer 1", verdict: null });
  });

  it("refuse une révision non publiée, un reviewer arrêté et liste toutes les erreurs", () => {
    const c = create();
    const r = join_(c);
    repo.write("src/csv.ts", lines(21));
    repo.commit("pas encore publié");
    expect(reviews.get(c.review.id).revisions).toHaveLength(2);
    const errs = issues(() =>
      publish(r, {
        publication: 2,
        verdict: "maybe",
        comments: [
          { path: "src/csv.ts", line: 0, kind: "fix", body: "x" },
          { path: "src/nope.ts", line: 1, body: "x" },
          { target: "@file:x", kind: "suggest", body: "x" },
          { target: "@summary", line: 3, kind: "suggest", body: "x" },
          "x",
        ],
        replies: [{ thread: "T1", action: "fixed", body: "x" }],
      }),
    );
    expect(errs.map((e) => e.path)).toEqual([
      "publication", "verdict", "comments[4]", "comments[0].line", "comments[1].kind", "comments[2].target", "comments[3].line", "replies[0].thread", "replies[0].action",
    ]);
    expect(errs[0]!.message).toContain("publication 2 inconnue (publications de l'owner : 1 à 1)");
    // Fichier absent de la révision relue : l'ancrage le dit, avec le chemin du commentaire.
    expect(issues(() => publish(r, { publication: 1, verdict: "comment", comments: [{ path: "src/nope.ts", line: 1, kind: "suggest", body: "x" }] }))).toEqual([
      { path: "comments[0]", message: "src/nope.ts n'existe pas dans feat/csv" },
    ]);
    expect(reviews.get(c.review.id).threads).toEqual([]);
    expect(issues(() => publish(r, {}))).toEqual([
      { path: "publication", message: expect.stringContaining("requis") },
      { path: "verdict", message: expect.stringContaining("requis") },
    ]);

    agents.stopReviewing(fresh(r));
    expect(refused(() => publish(r, { publication: 1, verdict: "approve" }))).toContain("votre clé n'accepte plus que lr resume");
    expect(refused(() => agents.stopReviewing(fresh(r)))).toContain("déjà plus");
    expect(refused(() => agents.stopReviewing(ownerRef(c)))).toContain("réservé aux reviewers");
  });

  it("résout et rouvre les fils, et refuse une revue fermée", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "x" }, { path: "src/csv.ts", line: 6, kind: "fix", body: "y" }] });
    publish(ownerRef(c), { replies: [{ thread: "T1", action: "fixed", body: "ok" }, { thread: "T2", action: "fixed", body: "ok" }] });
    expect(issues(() => publish(r, { publication: 2, verdict: "changes", replies: [{ thread: "T1", action: "resolve" }, { thread: "T2", action: "reopen" }] }))).toEqual([
      { path: "replies[1].body", message: expect.stringContaining("texte non vide") },
    ]);
    publish(r, { publication: 2, verdict: "changes", replies: [{ thread: "T1", action: "resolve" }, { thread: "T2", action: "reopen", body: "Toujours là." }] });
    expect(reviews.get(c.review.id).threads.map((t) => t.status)).toEqual(["resolved", "open"]);
    agents.close(ownerRef(c), false);
    expect(refused(() => publish(r, { publication: 2, verdict: "approve" }))).toContain("est fermée");
    expect(refused(() => agents.startReviewing(c.review.uid, notify))).toContain("est fermée");
    expect(refused(() => agents.close(r, false))).toContain("réservé à l'owner");
    agents.close(ownerRef(c), true);
    expect(reviews.get(c.review.id).state).toBe("open");
  });
});

describe("approbation", () => {
  it("attend tous les reviewers, sans fil bloquant ni commit non publié", () => {
    const c = create();
    const r1 = join_(c);
    const r2 = join_(c, "relecteur");
    expect(summary(r1).notReady).toBe("en attente de l'approbation de reviewer 1, relecteur");
    publish(r1, { publication: 1, verdict: "approve" });
    expect(summary(r1)).toMatchObject({ readyForPr: false, approvedBy: ["reviewer 1"], notReady: "en attente de l'approbation de relecteur" });
    publish(r2, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "x" }] });
    publish(r2, { publication: 1, verdict: "comment", replies: [{ thread: "T1", body: "précision" }] });
    // « Commentaires » ne remplace pas un verdict.
    expect(summary(r1).reviewers.map((x) => x.verdict)).toEqual(["approve", "changes"]);
    publish(r2, { publication: 1, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] });
    expect(summary(r1)).toMatchObject({ readyForPr: true, notReady: null, approvedBy: ["reviewer 1", "relecteur"], needsHuman: null });

    // Un commit non publié bloque.
    repo.write("src/csv.ts", lines(21));
    repo.commit("encore");
    expect(summary(r1)).toMatchObject({ readyForPr: false, unpublishedCommits: 1, notReady: "1 commit pas encore publié par l'owner" });
    // Une nouvelle publication demande de nouvelles approbations.
    publish(ownerRef(c), {});
    expect(summary(r1)).toMatchObject({ readyForPr: false, approvedBy: [], notReady: "en attente de l'approbation de reviewer 1, relecteur" });
    // Une approbation depuis un contexte périmé est refusée ; changes et comment restent acceptés.
    expect(issues(() => publish(r1, { publication: 1, verdict: "approve" }))).toEqual([
      { path: "publication", message: "publication 1 périmée : la dernière est 2, relisez avec lr resume" },
    ]);
    expect(publish(r1, { publication: 1, verdict: "comment", body: "Vu." }).role).toBe("reviewer");
    publish(r1, { publication: 2, verdict: "approve" });
    expect(summary(r1).approvedBy).toEqual(["reviewer 1"]);
  });

  it("refuse une approbation d'une publication republiée sans commit depuis le contexte du reviewer", () => {
    // Publication 1 : architecture. Publication 2 : le code, sur la même tête.
    const c = create({ title: "x", manifest: { ...manifest, review: "architecture" } });
    const r = join_(c);
    publish(ownerRef(c), { manifest });
    expect(reviews.get(c.review.id).rounds.filter((x) => x.role === "author").map((x) => [x.revision, x.scope ?? "code"])).toEqual([
      [1, "architecture"],
      [1, "code"],
    ]);
    expect(issues(() => publish(r, { publication: 1, verdict: "approve" }))[0]!.message).toContain("publication 1 périmée");
    publish(r, { publication: 2, verdict: "approve" });
    expect(summary(r)).toMatchObject({ readyForPr: true, approvedBy: ["reviewer 1"] });
  });

  it("un verdict humain approve ne vaut pas pour une publication d'architecture", () => {
    const c = create({ title: "x", manifest: { ...manifest, review: "architecture" } });
    const r = join_(c);
    publish(r, { publication: 1, verdict: "approve" });
    expect(summary(r).architecture.state).toBe("approved");
    // L'humain approuve sans cocher « Revue d'architecture » (case décochée une fois l'architecture approuvée).
    reviews.submit(c.review.id, human, { verdict: "approve" });
    const s = summary(r);
    expect(s).toMatchObject({ readyForPr: false, approvedBy: ["reviewer 1"] });
    expect(s.notReady).toContain("la dernière publication est une revue d'architecture");
  });

  it("distingue une branche en retard sur la tête publiée d'une tête publiée perdue", () => {
    const c = create();
    const r = join_(c);
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    repo.commit("correctif");
    publish(ownerRef(c), { message: "Correctif." });
    publish(r, { publication: 2, verdict: "approve" });
    expect(summary(r).readyForPr).toBe(true);
    // Branche en retard (pas encore mise à jour, ou reset en arrière) : rien n'est perdu, pas d'alerte de reset.
    repo.git("reset", "-q", "--hard", "HEAD~1");
    let s = summary(r);
    expect(s).toMatchObject({ readyForPr: true, unpublishedCommits: 0, publishedHeadLost: false, branchBehind: true });
    const published = reviews.get(c.review.id).revisions.find((x) => x.n === s.published)!.head;
    expect(buildContext(reviews, ownerRef(c)).data.next.command).toBe(`git merge --ff-only ${published}`);
    expect(refused(() => publish(ownerRef(c), { message: "Recul." }))).toContain(`git merge --ff-only ${published}`);
    expect(refused(() => publish(ownerRef(c), { message: "Recul." }))).toContain("git revert <sha du commit> et lr publish");
    // Publier ferait reculer la revue : refusé.
    expect(refused(() => publish(ownerRef(c), { message: "Recul." }))).toContain("est en retard sur la tête publiée");
    // Divergence (reset puis un autre commit) : la tête publiée est perdue.
    repo.write("src/csv.ts", lines(22));
    repo.commit("autre chose");
    s = summary(r);
    expect(s).toMatchObject({ readyForPr: false, unpublishedCommits: 1, publishedHeadLost: true, branchBehind: false });
    expect(s.notReady).toContain("la branche ne contient plus la tête publiée");
    expect(s.notReady).toContain("publiez l'état actuel");
    expect(buildContext(reviews, ownerRef(c)).data.next.command).toBe(`lr publish --key ${c.key} --file publication.json`);
    // Republier l'état actuel est accepté : une nouvelle révision, sur la tête courante.
    const res = publish(ownerRef(c), { message: "Nouvelle version." });
    const head = repo.git("rev-parse", "HEAD").trim();
    expect(res.review.revisions.find((x) => x.n === res.round.revision)!.head).toBe(head);
    s = summary(r);
    expect(s).toMatchObject({ publishedHeadLost: false, round: 3, readyForPr: false, notReady: "en attente de l'approbation de reviewer 1" });
  });

  it("demande l'humain quand un reviewer arrête sans approuver", () => {
    const c = create();
    const r1 = join_(c);
    const r2 = join_(c);
    publish(r1, { publication: 1, verdict: "approve" });
    agents.stopReviewing(fresh(r2));
    const s = summary(r1);
    expect(s.needsHuman).toBe("pas de consensus : reviewer 2 a arrêté sans approuver");
    expect(s.notReady).toBe("reviewer 2 a arrêté sans approuver");
    expect(s.reviewers[1]).toMatchObject({ state: "stopped", counted: true, verdict: null });
  });

  it("donne la priorité au verdict humain sur la dernière publication", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "x" }] });
    // L'humain, dans l'interface, approuve malgré le fil bloquant.
    reviews.submit(c.review.id, human, { verdict: "approve" });
    expect(summary(r)).toMatchObject({ readyForPr: true, approvedBy: ["Humain Test"], blocking: 1 });
    // Puis demande des changements alors que le reviewer approuve.
    publish(r, { publication: 1, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] });
    reviews.submit(c.review.id, human, { verdict: "changes", body: "Non." });
    expect(summary(r)).toMatchObject({ readyForPr: false, notReady: "Humain Test (humain) a demandé des changements" });
  });

  it("efface les verdicts quand l'humain relance les revues", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "approve" });
    expect(summary(r).readyForPr).toBe(true);
    // « Relancer les revues » (interface, PR C) : l'état qu'il enregistre.
    const at = new Date(Date.now() + 5).toISOString();
    reviews.store.update(c.review.id, (rv) => {
      rv.relaunchedAt = at;
      for (const p of rv.participants) if (p.role === "reviewer") p.stopped = { at, reason: "relaunched" };
    });
    let s = summary(r);
    expect(s).toMatchObject({ readyForPr: false, approvedBy: [], needsHuman: null, notReady: "aucun reviewer" });
    expect(s.reviewers[0]).toMatchObject({ state: "relaunched", counted: false });
    while (Date.now() <= Date.parse(at)) {}
    const r2 = join_(c);
    publish(r2, { publication: 1, verdict: "approve" });
    s = summary(r);
    expect(s).toMatchObject({ readyForPr: true, approvedBy: ["reviewer 2"] });
  });
});

describe("start-reviewing et resume", () => {
  it("donne au reviewer tout le contexte, puis à l'owner les revues reçues", () => {
    const c = create();
    expect(refused(() => agents.startReviewing("zzzz", notify))).toContain("Revue introuvable");
    const r = agents.startReviewing(String(c.review.id), { kind: "owner" });
    expect(r.participant).toMatchObject({ role: "reviewer", name: "reviewer 1" });
    expect(refused(() => agents.startReviewing(c.review.uid, notify, "Reviewer 1"))).toContain("déjà pris");
    const rev = reviews.get(c.review.id).revisions[0]!;
    let ctx = buildContext(reviews, r);
    expect(ctx.data.you).toMatchObject({ role: "reviewer", name: "reviewer 1", key: r.key, notify: "owner" });
    expect(ctx.data.published).toMatchObject({ publication: 1, review: "code", revision: 1, head: rev.head, mergeBase: rev.base, lastReviewed: null });
    expect(ctx.markdown).toContain(`git diff ${rev.base}..${rev.head}`);
    expect(ctx.markdown).toContain('"summary": "Exporte la liste en CSV."');
    expect(ctx.markdown).toContain("## Publications de l'owner depuis votre dernière revue (1)");
    expect(ctx.markdown).toContain(`lr publish --key ${r.key} --file revue.json`);
    expect(ctx.data.next.example).toMatchObject({ publication: 1, verdict: "changes" });

    publish(r, { publication: 1, verdict: "changes", body: "Un point.", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Pas d'échappement." }] });
    const o = ownerRef(c);
    ctx = buildContext(reviews, o);
    expect(ctx.markdown).toContain("## Fils non résolus (1)");
    expect(ctx.markdown).toContain("### T1 · src/csv.ts L5 · À corriger (bloquant) · ouvert");
    expect(ctx.markdown).toContain("- **reviewer 1** : Pas d'échappement.");
    expect(ctx.markdown).toContain("## Revues reçues depuis votre dernière publication (1)");
    expect(ctx.markdown).toContain("Un point.");
    expect(ctx.data.next.command).toBe(`lr publish --key ${o.key} --file reponse.json`);
    expect(ctx.data.next.example).toMatchObject({ replies: [{ thread: "T1", action: "fixed" }] });

    // Le reviewer a relu : après une nouvelle publication, il reçoit le diff depuis sa revue.
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    const fix = repo.commit("fix");
    publish(o, { replies: [{ thread: "T1", action: "fixed", body: "Échappé." }], message: "Correctif." });
    ctx = buildContext(reviews, fresh(r));
    expect(ctx.data.published.lastReviewed).toEqual({ revision: 1, head: rev.head });
    expect(ctx.markdown).toContain(`git diff ${rev.head}..${fix}`);
    expect(ctx.markdown).toContain("Correctif.");
    expect(ctx.data.rounds).toHaveLength(1);
  });

  it("met le contact à jour", () => {
    const c = create();
    const r = join_(c);
    const updated = agents.resume(r.key, { kind: "url", url: "https://example.invalid/new" });
    expect(updated.local.notify).toEqual({ kind: "url", url: "https://example.invalid/new" });
    expect(reviews.store.readLocal().keys[r.key]!.notify).toEqual({ kind: "url", url: "https://example.invalid/new" });
    expect(agents.resume(c.key).local.notify).toEqual(notify);
  });

  it("refuse de rejoindre une revue sans owner (créée depuis l'interface)", () => {
    const { review } = reviews.open({ base: "main", head: "feat/csv", author: human });
    expect(refused(() => agents.startReviewing(String(review.id), notify))).toContain("n'a pas d'owner");
    expect(refused(() => create())).toContain("créée depuis l'interface, sans owner");
  });
});

describe("publication relue, fils du reviewer et architecture", () => {
  it("résout les cibles sur le manifeste de la publication relue", () => {
    const v1 = { ...manifest, attention: [{ level: "risk", text: "A" }, { level: "unsure", text: "B" }] };
    const c = create({ title: "x", manifest: v1 });
    const r = join_(c);
    // L'owner republie le manifeste avec les points inversés pendant que le reviewer lit la publication 1.
    publish(ownerRef(c), { manifest: { ...v1, attention: [v1.attention[1], v1.attention[0]] } });
    publish(r, { publication: 1, verdict: "comment", comments: [{ target: "@attention:0", kind: "question", body: "À propos de A." }] });
    const t = reviews.get(c.review.id).threads[0]!;
    expect(t.target).toEqual({ type: "attention", index: 0, text: "A" });
    // Dans le manifeste courant, l'indice 0 est B : le fil est « absent » plutôt que rattaché au mauvais point.
    expect(buildContext(reviews, fresh(r)).data.threads[0]).toMatchObject({ missing: true });
    expect(issues(() => publish(r, { publication: 1, verdict: "comment", comments: [{ target: "@attention:5", kind: "suggest", body: "x" }] }))[0]!.message).toContain(
      "Cible absente du manifeste relu (version 1)",
    );
  });

  it("ne laisse un reviewer résoudre ou rouvrir que ses propres fils", () => {
    const c = create();
    const r1 = join_(c);
    const r2 = join_(c);
    publish(r1, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "x" }] });
    publish(ownerRef(c), { replies: [{ thread: "T1", action: "fixed", body: "Corrigé." }] });
    const errs = issues(() => publish(r2, { publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] }));
    expect(errs).toEqual([
      { path: "replies[0].action", message: "T1 a été ouvert par reviewer 1, pas par vous : seul son auteur le résout ou le rouvre (une simple réponse reste possible)" },
    ]);
    expect(issues(() => publish(r2, { publication: 2, verdict: "comment", replies: [{ thread: "T1", action: "reopen", body: "Non." }] }))[0]!.path).toBe("replies[0].action");
    // L'exemple de revue.json ne propose resolve que sur les fils du reviewer.
    expect(buildContext(reviews, fresh(r2)).data.next.example).not.toHaveProperty("replies");
    publish(r2, { publication: 2, verdict: "comment", replies: [{ thread: "T1", body: "D'accord avec le correctif." }] });
    expect(reviews.get(c.review.id).threads[0]!.status).toBe("fixed");
    expect(buildContext(reviews, fresh(r1)).data.next.example).toMatchObject({ publication: 2, replies: [{ thread: "T1", action: "resolve" }] });
    publish(r1, { publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] });
    // L'humain, dans l'interface, garde le droit de tout résoudre.
    publish(r1, { publication: 2, verdict: "comment", comments: [{ path: "src/csv.ts", line: 6, kind: "fix", body: "y" }] });
    reviews.reply(c.review.id, 2, human, { action: "resolve", body: "Tranché." });
    reviews.submit(c.review.id, human);
    expect(reviews.get(c.review.id).threads.map((t) => t.status)).toEqual(["resolved", "resolved"]);
  });

  it("dit à l'owner quoi faire après la revue d'architecture", () => {
    const c = create({ title: "x", manifest: { ...manifest, review: "architecture" } });
    const r = join_(c);
    const next = () => buildContext(reviews, ownerRef(c)).data.next;
    expect(next().command).toBe(`lr resume --key ${c.key}`);
    // « changes » sans fil bloquant est refusé : l'owner n'aurait rien à corriger.
    expect(issues(() => publish(r, { publication: 1, verdict: "changes", body: "Découpez autrement." }))).toEqual([
      { path: "verdict", message: "changes demande au moins un commentaire `fix` (ou un fil `fix` rouvert) ; sinon utilisez comment" },
    ]);
    // Un fil ouvert : l'exemple republie l'architecture corrigée avec les réponses.
    publish(r, { publication: 1, verdict: "changes", comments: [{ target: "@component:csv", kind: "fix", body: "Trop gros." }] });
    expect(next().example).toMatchObject({ manifest: { review: "architecture" }, replies: [{ thread: "T1", action: "fixed" }] });
    publish(ownerRef(c), { manifest: { ...manifest, review: "architecture", summary: "v2" }, replies: [{ thread: "T1", action: "fixed", body: "Découpé." }] });
    publish(r, { publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] });
    // Approuvée : implémenter, puis publier un manifeste code (même avec des commits non publiés).
    repo.write("src/csv.ts", lines(21));
    repo.commit("implémentation");
    const n = next();
    expect(n.text).toContain("L'architecture est approuvée");
    expect(n.command).toBe(`lr publish --key ${c.key} --file code.json`);
    expect(n.example).toMatchObject({ manifest: { review: "code" } });
    expect(JSON.stringify(n.example)).not.toContain('"architecture"');
  });
});

describe("round 2 : publication relue, réponses, changes, noms", () => {
  /** Ajoute à la revue ce qu'une autre machine aurait écrit, par la fusion d'un snapshot. */
  function importFromOtherMachine(id: number, edit: (s: Snapshot) => void) {
    const s = exportReview(reviews.get(id));
    edit(s);
    reviews.store.modify(id, (rv) => (mergeInto(rv, s), true));
  }

  it("ne compte pas un verdict sur une publication ancienne de même révision", () => {
    const c = create();
    const r = join_(c);
    // Publication 2 : nouveau manifeste, même tête (révision 1).
    publish(ownerRef(c), { manifest: { ...manifest, summary: "v2" } });
    publish(r, { publication: 1, verdict: "comment", body: "Vu." });
    expect(summary(r).reviewers[0]).toMatchObject({ verdict: null });
    // Le reviewer n'a pas encore relu la publication 2 : son contexte le lui demande toujours.
    const next = buildContext(reviews, fresh(r)).data.next;
    expect(next.command).toBe(`lr publish --key ${r.key} --file revue.json`);
    expect(next.example).toMatchObject({ publication: 2 });
    expect(reviews.get(c.review.id).rounds.at(-1)!.publication).toBe(reviews.get(c.review.id).rounds[0]!.uid);
  });

  it("ne compte pas pour le code un verdict d'architecture importé après la publication du code", () => {
    const c = create({ title: "x", manifest: { ...manifest, review: "architecture" } });
    const r = join_(c);
    const pub1 = reviews.get(c.review.id).rounds[0]!;
    publish(ownerRef(c), { manifest });
    const later = new Date(Date.now() + 60_000).toISOString();
    const head = reviews.get(c.review.id).revisions[0]!.head;
    const round = (uid: string, publication?: string) => ({
      uid,
      author: { name: "reviewer 1", agent: true, pid: r.participant.pid },
      role: "reviewer" as const,
      verdict: "approve" as const,
      body: "",
      at: later,
      revision: head,
      threads: [],
      comments: [],
      scope: "architecture" as const,
      ...(publication ? { publication } : {}),
    });
    // Avec l'uid de la publication relue (publication 1, architecture).
    importFromOtherMachine(c.review.id, (s) => s.rounds.push(round("aaaaaaaaaa", pub1.uid)));
    expect(summary(r)).toMatchObject({ readyForPr: false, reviewers: [{ verdict: null }] });
    // Round écrit sans ce champ : la portée suffit à l'écarter.
    importFromOtherMachine(c.review.id, (s) => s.rounds.push(round("bbbbbbbbbb")));
    expect(summary(r)).toMatchObject({ readyForPr: false, reviewers: [{ verdict: null }] });
    // Le champ voyage dans le snapshot.
    expect(exportReview(reviews.get(c.review.id)).rounds.find((x) => x.uid === "aaaaaaaaaa")!.publication).toBe(pub1.uid);
  });

  it("ne redemande pas à l'owner de traiter une question à laquelle il a répondu", () => {
    const c = create();
    const r = join_(c);
    publish(r, {
      publication: 1,
      verdict: "changes",
      comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Échapper." }, { target: "@summary", kind: "question", body: "Et l'UTF-8 ?" }],
    });
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    repo.commit("fix");
    publish(ownerRef(c), { replies: [{ thread: "T1", action: "fixed", body: "Échappé." }, { thread: "T2", body: "Oui, UTF-8." }] });
    const ctx = buildContext(reviews, ownerRef(c)).data;
    expect(ctx.threads.find((t) => t.id === "T2")).toMatchObject({ status: "open", answered: true });
    expect(ctx.next.text).toContain("Attendez les revues");
    // Le reviewer relance la question : à traiter de nouveau.
    publish(r, { publication: 2, verdict: "changes", replies: [{ thread: "T2", body: "Et le BOM ?" }, { thread: "T1", action: "reopen", body: "Pas tout." }] });
    expect(buildContext(reviews, ownerRef(c)).data.next.example).toMatchObject({ replies: [{ thread: "T1" }, { thread: "T2" }] });
  });

  it("passe à la revue du code quand l'architecture est approuvée, même avec une question répondue ou non", () => {
    const c = create({ title: "x", manifest: { ...manifest, review: "architecture" } });
    const r = join_(c);
    publish(r, { publication: 1, verdict: "approve", comments: [{ target: "@summary", kind: "question", body: "Pourquoi CSV ?" }] });
    const next = buildContext(reviews, ownerRef(c)).data.next;
    expect(next.command).toBe(`lr publish --key ${c.key} --file code.json`);
    expect(next.example).toMatchObject({ manifest: { review: "code" }, replies: [{ thread: "T1" }] });
  });

  it("refuse changes sans fil bloquant et dit qui demande des changements", () => {
    const c = create();
    const r1 = join_(c);
    join_(c);
    expect(issues(() => publish(r1, { publication: 1, verdict: "changes", body: "Refais tout." }))[0]).toEqual({
      path: "verdict",
      message: "changes demande au moins un commentaire `fix` (ou un fil `fix` rouvert) ; sinon utilisez comment",
    });
    // Un commentaire non bloquant ne suffit pas.
    expect(issues(() => publish(r1, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "suggest", body: "x" }] }))[0]!.path).toBe("verdict");
    publish(r1, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Échapper." }] });
    expect(summary(r1).notReady).toBe("reviewer 1 demande des changements ; en attente de l'approbation de reviewer 2 ; 1 fil bloquant");
    // Résoudre son dernier fil bloquant en gardant changes : refusé.
    expect(issues(() => publish(r1, { publication: 1, verdict: "changes", replies: [{ thread: "T1", action: "resolve" }] }))[0]!.path).toBe("verdict");
  });

  it("scénario A : un fil marqué corrigé doit recevoir une réaction, et approve ne laisse pas de fil bloquant", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Échapper." }] });
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    repo.commit("fix");
    publish(ownerRef(c), { replies: [{ thread: "T1", action: "fixed", body: "Échappé." }] });
    expect(issues(() => publish(r, { publication: 2, verdict: "approve" }))).toEqual([
      { path: "replies", message: "T1 : l'owner l'a marqué corrigé, répondez-y : resolve, reopen ou une réponse" },
      { path: "verdict", message: "approve laisse T1 bloquant : resolve s'il convient, sinon changes avec reopen" },
    ]);
    // Une simple réponse ne suffit pas pour approuver, ni pour demander des changements sans rouvrir.
    expect(issues(() => publish(r, { publication: 2, verdict: "approve", replies: [{ thread: "T1", body: "Vu." }] })).map((e) => e.path)).toEqual(["verdict"]);
    expect(issues(() => publish(r, { publication: 2, verdict: "changes", replies: [{ thread: "T1", body: "Vu." }] })).map((e) => e.path)).toEqual(["verdict"]);
    publish(r, { publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] });
    expect(summary(r).readyForPr).toBe(true);
  });

  it("scénario B : une réponse de l'owner doit recevoir une réaction, et changes ne compte que ce qui reste à traiter", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Échapper." }] });
    publish(ownerRef(c), { replies: [{ thread: "T1", body: "Échapper quoi exactement ?" }] });
    expect(issues(() => publish(r, { publication: 2, verdict: "changes", body: "Toujours." }))).toEqual([
      { path: "replies", message: "T1 : l'owner y a répondu, répondez-y : resolve, reopen ou une réponse" },
      { path: "verdict", message: "changes demande au moins un commentaire `fix` (ou un fil `fix` rouvert) ; sinon utilisez comment" },
    ]);
    // Répondre au fil le remet à traiter par l'owner : changes est accepté.
    publish(r, { publication: 2, verdict: "changes", replies: [{ thread: "T1", body: "Les virgules et les guillemets." }] });
    const next = buildContext(reviews, ownerRef(c)).data.next;
    expect(next.example).toMatchObject({ replies: [{ thread: "T1" }] });
  });

  it("refuse une revue vide sur la dernière publication", () => {
    const c = create();
    const r = join_(c);
    expect(issues(() => publish(r, { publication: 1, verdict: "comment", body: "Vu." }))).toEqual([
      { path: "verdict", message: "revue vide : approve, ou changes avec un commentaire fix, ou comment avec au moins un commentaire" },
    ]);
    publish(r, { publication: 1, verdict: "comment", comments: [{ target: "@summary", kind: "question", body: "Pourquoi ?" }] });
    expect(reviews.get(c.review.id).rounds.at(-1)!.verdict).toBe("comment");
  });

  it("affiche partout le nom du participant et regroupe les verdicts par pid", () => {
    const c = create({ title: "x", manifest: { ...manifest, review: "architecture" } });
    const r1 = join_(c);
    publish(r1, { publication: 1, verdict: "changes", comments: [{ target: "@component:csv", kind: "fix", body: "Trop gros." }] });
    // Sur une autre machine, un second « reviewer 1 » a rejoint et approuvé.
    const pub1 = reviews.get(c.review.id).rounds[0]!;
    const other = "zzzzzzzzzz";
    importFromOtherMachine(c.review.id, (s) => {
      s.review.participants.push({ pid: other, role: "reviewer", name: "reviewer 1", agent: true, joinedAt: new Date(Date.now() + 1000).toISOString() });
      s.rounds.push({
        uid: "cccccccccc",
        author: { name: "reviewer 1", agent: true, pid: other },
        role: "reviewer",
        verdict: "approve",
        body: "Très bien.",
        at: new Date(Date.now() + 2000).toISOString(),
        revision: s.review.revisions[0]!.head,
        threads: [],
        comments: [],
        scope: "architecture",
        publication: pub1.uid,
      });
    });
    const rv = reviews.get(c.review.id);
    expect(rv.participants.map((p) => p.name)).toEqual(["owner", "reviewer 1", "reviewer 1 (zzzz)"]);
    const s = reviews.summary(rv);
    expect(s.architecture).toEqual({ state: "changes", by: ["reviewer 1"] });
    expect(s.reviewers.map((x) => [x.name, x.verdict])).toEqual([["reviewer 1", "changes"], ["reviewer 1 (zzzz)", "approve"]]);
    expect(s.lastActivity).toBe("reviewer 1 (zzzz) : architecture, approuvé");
    const md = buildContext(reviews, ownerRef(c)).markdown;
    expect(md).toContain("reviewer 1 (zzzz) (agent) · Approuvé");
    expect(md).toContain("- **reviewer 1** : Trop gros.");
    const view = reviews.view(c.review.id, human);
    expect(view.review.rounds.at(-1)!.author.name).toBe("reviewer 1 (zzzz)");
  });
});

describe("médias", () => {
  it("copie les médias du manifeste, chemins relatifs au fichier", () => {
    writeFileSync(join(scratch, "a.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]));
    const c = create({ title: "x", manifest: { ...manifest, media: [{ id: "shot", title: "Écran", after: "a.png" }] } });
    const id = c.review.manifests[0]!.data.media![0]!.after!;
    expect(id).toMatch(/^[0-9a-f]{12}\.png$/);
    expect(reviews.mediaFile(c.review.id, id)).toContain(String(c.review.id));
  });
});
