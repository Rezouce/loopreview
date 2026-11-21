import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMAND_NAMES, COMMAND_OPTIONS, COMMON_OPTIONS, SKILLS } from "../src/cli/main.ts";
import { Projects } from "../src/core/projects.ts";
import { Reviews } from "../src/core/reviews.ts";
import { CONFIG_DIR, lines, lr, lrWith, makeRepo, type Repo } from "./helpers.ts";

let repo: Repo;
let scratch: string;

beforeEach(() => {
  repo = makeRepo();
  repo.write("src/csv.ts", lines(20));
  repo.commit("init");
  repo.git("checkout", "-q", "-b", "feat/csv");
  repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',')\n"));
  repo.commit("feat: csv");
  scratch = mkdtempSync(join(tmpdir(), "lr-cli-"));
});
afterEach(() => {
  repo.cleanup();
  rmSync(scratch, { recursive: true, force: true });
});

const NOTIFY = "url:http://127.0.0.1:9/hook";
const manifest = {
  version: 1,
  review: "code",
  summary: "Exporte la liste au format CSV.",
  attention: [{ level: "breaking", text: "Le séparateur passe à la virgule.", refs: ["csv"] }],
  components: [{ id: "csv", name: "Export CSV", status: "added", files: ["src/**"] }],
};

let n = 0;
/** Écrit un fichier JSON à publier et renvoie son chemin. */
function file(data: unknown): string {
  const path = join(scratch, `p${++n}.json`);
  writeFileSync(path, JSON.stringify(data));
  return path;
}

const ok = async (...argv: string[]) => {
  const res = await lr(repo.dir, ...argv);
  if (res.code !== 0) throw new Error(`lr ${argv.join(" ")} : ${res.err}`);
  return res;
};

/** Crée la revue : renvoie sa clé d'owner, son uid et son id. */
async function create(payload: unknown = { title: "Export CSV", manifest }) {
  return (await ok("publish", "--file", file(payload), "--notify", NOTIFY, "--json")).json() as { key: string; uid: string; id: number };
}

/** Un reviewer rejoint la revue : renvoie sa clé. */
async function join_(uid: string, ...more: string[]): Promise<string> {
  return (await ok("start-reviewing", uid, "--notify", "owner", "--json", ...more)).json().you.key;
}

describe("CLI", () => {
  it("affiche l'aide et répond à une commande inconnue ou supprimée avec la liste des commandes", async () => {
    expect((await lr(repo.dir, "help")).out).toContain("lr <commande>");
    for (const old of ["open", "list", "show", "describe", "diff", "comment", "reply", "resolve", "reopen", "submit", "threads", "feedback", "wait", "push", "pull", "link", "pr", "guide"]) {
      const res = await lr(repo.dir, old);
      expect(res.code, old).toBe(2);
      expect(res.err).toContain(`Commande inconnue : ${old}. Commandes : publish, start-reviewing, resume, stop-reviewing, close, create-pr, install-skills`);
    }
    // --as et --human n'existent plus.
    expect((await lr(repo.dir, "publish", "--file", "x.json", "--as", "codex")).code).toBe(2);
    expect((await lr(repo.dir, "resume", "--human")).code).toBe(2);
    expect((await lr(repo.dir, "publish")).err).toContain("--file est requis");
  });

  it("crée la revue, affiche la clé de l'owner et ajoute le dépôt aux projets", async () => {
    const res = await ok("publish", "--file", file({ title: "Export CSV", manifest }), "--notify", NOTIFY);
    expect(res.out).toContain("Revue #1 créée : feat/csv → main (base : branche par défaut du dépôt)");
    expect(res.out).toContain("Publication 1/5 : révision 1");
    expect(res.out).toContain("manifeste version 1 (revue code)");
    const key = /^\s+([a-z2-7]{10}\.[a-z2-7]{10}\.[a-z2-7]{10})$/m.exec(res.out)?.[1];
    expect(key).toBeTruthy();
    expect(res.out).toContain("Gardez-la");
    const uid = new Reviews(repo.dir).list()[0]!.uid;
    expect(res.out).toContain(`lr start-reviewing ${uid} --notify owner`);
    const local = JSON.parse(readFileSync(new Reviews(repo.dir).store.localFile, "utf8"));
    expect(local.keys[key!].notify).toEqual({ kind: "url", url: "http://127.0.0.1:9/hook" });
    const listed = new Projects(CONFIG_DIR).list().map((p) => p.path.toLowerCase());
    expect(listed).toContain(resolve(repo.dir).toLowerCase());
  });

  it("exige --notify, accepte LR_NOTIFY et refuse les contacts invalides", async () => {
    const payload = file({ title: "Export CSV", manifest });
    const missing = await lr(repo.dir, "publish", "--file", payload);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("--notify est requis (ou la variable LR_NOTIFY)");
    expect((await lr(repo.dir, "publish", "--file", payload, "--notify", "owner")).err).toContain("réservé aux reviewers");
    expect((await lr(repo.dir, "publish", "--file", payload, "--notify", "none")).err).toContain("n'existe pas");
    expect(new Reviews(repo.dir).list()).toEqual([]);
    const res = await lrWith({ env: { LR_NOTIFY: "cmd:echo {message}" } }, repo.dir, "publish", "--file", payload, "--json");
    expect(res.code, res.err).toBe(0);
    const local = new Reviews(repo.dir).store.readLocal();
    expect(local.keys[res.json().key]!.notify).toEqual({ kind: "cmd", command: "echo {message}" });
  });

  it("refuse la création sur HEAD détaché, sur la base ou quand une revue est déjà ouverte, et liste les erreurs", async () => {
    repo.git("checkout", "-q", "--detach");
    expect((await lr(repo.dir, "publish", "--file", file({ title: "x", manifest }), "--notify", NOTIFY)).err).toContain("HEAD est détaché");
    repo.git("checkout", "-q", "main");
    expect((await lr(repo.dir, "publish", "--file", file({ title: "x", manifest }), "--notify", NOTIFY)).err).toContain("qui est la base");
    repo.git("checkout", "-q", "feat/csv");
    const bad = await lr(repo.dir, "publish", "--file", file({ manifest: { version: 1 }, verdict: "approve", extra: 1 }), "--notify", NOTIFY);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("Publication refusée, rien n'a été enregistré (4 erreurs)");
    expect(bad.err).toContain("  - verdict : réservé aux reviewers (lr start-reviewing)");
    expect(bad.err).toContain("  - extra : champ inconnu");
    expect(bad.err).toContain("  - title : texte non vide attendu");
    expect(bad.err).toContain("  - manifest.review : valeur attendue : architecture, code");
    writeFileSync(join(scratch, "broken.json"), "{ title: 1");
    expect((await lr(repo.dir, "publish", "--file", join(scratch, "broken.json"), "--notify", NOTIFY)).err).toContain("JSON illisible");
    const { id, uid } = await create();
    const again = await lr(repo.dir, "publish", "--file", file({ title: "x", manifest }), "--notify", NOTIFY);
    expect(again.err).toContain(`Une revue est déjà ouverte sur feat/csv : #${id} (uid ${uid}). Utilisez la clé de son owner`);
  });

  it("joue une boucle complète entre l'owner et un reviewer", async () => {
    const owner = await create();
    const start = await ok("start-reviewing", owner.uid.slice(0, 5), "--notify", "owner");
    expect(start.out).toContain(`Vous relisez la revue #${owner.id} en tant que « reviewer 1 »`);
    expect(start.out).toContain("## Manifeste");
    expect(start.out).toContain("## Code à relire : publication 1, révision 1");
    expect(start.out).toMatch(/git diff [0-9a-f]{40}\.\.[0-9a-f]{40}/);
    const reviewer = /clé de reviewer[^\n]*\n\s+(\S+)/.exec(start.out)![1]!;

    // Le reviewer envoie sa revue en un seul appel.
    const sent = await ok("publish", "--key", reviewer, "--file", file({
      publication: 1,
      verdict: "changes",
      body: "Un point bloquant.",
      comments: [
        { path: "src/csv.ts", line: 5, kind: "fix", body: "Pas d'échappement." },
        { target: "@component:csv", kind: "question", body: "Pourquoi ici ?" },
      ],
    }));
    expect(sent.out).toContain("Revue envoyée : changements demandés sur la révision 1, 2 fils (T1, T2), 0 réponse.");
    expect(sent.out).toContain("Prête pour la PR : non");
    expect(sent.out).toContain(`lr resume --key ${reviewer}`);

    // L'owner reprend : il voit la revue et la commande attendue.
    const resumed = await ok("resume", "--key", owner.key);
    expect(resumed.out).toContain("## Revues reçues depuis votre dernière publication (1)");
    expect(resumed.out).toContain("### T1 · src/csv.ts L5 · À corriger (bloquant) · ouvert");
    expect(resumed.out).toContain("### T2 · Composant « Export CSV » · Question · ouvert");
    expect(resumed.out).toContain(`lr publish --key ${owner.key} --file reponse.json`);

    repo.write("src/csv.ts", "// en-tête\n" + lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    const fix = repo.commit("fix: escape");
    const pub = await ok("publish", "--key", owner.key, "--file", file({
      replies: [{ thread: "T1", action: "fixed", commit: fix, body: "Échappé." }, { thread: "T2", body: "C'est le module d'export." }],
      message: "Corrections.",
    }));
    expect(pub.out).toContain("Publication 2/5 enregistrée : révision 2");
    expect(pub.out).toContain("2 réponses");

    // Le reviewer reprend : diff depuis sa revue, fil reporté d'une ligne.
    const ctx = (await ok("resume", "--key", reviewer, "--json")).json();
    expect(ctx.published.lastReviewed.revision).toBe(1);
    expect(ctx.threads.find((t: { id: string }) => t.id === "T1")).toMatchObject({ status: "fixed", line: 6, outdated: true });
    expect(ctx.rounds).toHaveLength(1);
    expect(ctx.next.example.publication).toBe(2);
    await ok("publish", "--key", reviewer, "--file", file({ publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }, { thread: "T2", action: "resolve" }] }));

    const done = (await ok("resume", "--key", owner.key, "--json")).json();
    expect(done.summary).toMatchObject({ readyForPr: true, approvedBy: ["reviewer 1"] });
    expect(done.next.command).toBe(`lr create-pr --key ${owner.key}`);

    // Un reviewer qui a fini peut arrêter ; sa clé ne sert plus qu'à resume.
    const stop = await ok("stop-reviewing", "--key", reviewer);
    expect(stop.out).toContain("n'accepte plus que lr resume");
    expect((await lr(repo.dir, "publish", "--key", reviewer, "--file", file({ revision: 2, verdict: "approve" }))).err).toContain("n'accepte plus que lr resume");
    expect((await lr(repo.dir, "resume", "--key", reviewer)).code).toBe(0);
  });

  it("refuse les clés inconnues et les options d'un autre usage", async () => {
    const owner = await create();
    const fake = `${owner.uid}.aaaaaaaaaa.bbbbbbbbbb`;
    expect((await lr(repo.dir, "resume", "--key", fake)).err).toContain("Clé inconnue ici");
    expect((await lr(repo.dir, "resume", "--key", "nimporte")).err).toContain("Clé invalide");
    expect((await lr(repo.dir, "publish", "--key", owner.key, "--file", file({}), "--notify", NOTIFY)).err).toContain("lr resume --key K --notify");
    expect((await lr(repo.dir, "publish", "--file", file({}), "--branch", "x", "--notify", NOTIFY)).err).toContain("--branch s'utilise avec --key");
    const reviewer = await join_(owner.uid);
    expect((await lr(repo.dir, "publish", "--key", reviewer, "--file", file({ revision: 1, verdict: "approve" }), "--branch", "x")).err).toContain("réservé à l'owner");
    expect((await lr(repo.dir, "close", "--key", reviewer)).err).toContain("réservé à l'owner");
    expect((await lr(repo.dir, "stop-reviewing", "--key", owner.key)).err).toContain("réservé aux reviewers");
    expect((await lr(repo.dir, "create-pr", "--key", reviewer)).err).toContain("réservé à l'owner");
    expect((await lr(repo.dir, "start-reviewing", "--notify", "owner")).code).toBe(2);
  });

  it("met à jour le contact avec resume --notify", async () => {
    const owner = await create();
    const reviewer = await join_(owner.uid, "--name", "relecteur");
    const res = await ok("resume", "--key", reviewer, "--notify", "url:https://example.invalid/r");
    expect(res.out).toContain("Contact mis à jour : url:https://example.invalid/r");
    expect(res.out).toContain("- Vous : reviewer « relecteur »");
    expect((await ok("resume", "--key", reviewer, "--json")).json().you.notify).toBe("url:https://example.invalid/r");
    // LR_NOTIFY ne change pas un contact en silence.
    await lrWith({ env: { LR_NOTIFY: "cmd:x" } }, repo.dir, "resume", "--key", reviewer);
    expect((await ok("resume", "--key", reviewer, "--json")).json().you.notify).toBe("url:https://example.invalid/r");
    expect((await lr(repo.dir, "resume", "--key", owner.key, "--notify", "owner")).err).toContain("réservé aux reviewers");
  });

  it("ferme et rouvre la revue", async () => {
    const owner = await create();
    expect((await ok("close", "--key", owner.key)).out).toBe("Revue #1 fermée.\n");
    expect((await lr(repo.dir, "close", "--key", owner.key)).err).toContain("déjà fermée");
    expect((await lr(repo.dir, "start-reviewing", owner.uid, "--notify", "owner")).err).toContain("est fermée");
    expect((await lr(repo.dir, "publish", "--key", owner.key, "--file", file({ message: "x" }))).err).toContain("est fermée");
    expect((await ok("resume", "--key", owner.key)).out).toContain("lr close --key");
    expect((await ok("close", "--key", owner.key, "--undo")).out).toBe("Revue #1 rouverte.\n");
  });

  it("create-pr --dry-run refuse une revue pas prête, puis affiche la commande et le corps", async () => {
    const owner = await create({ title: "Export CSV", description: "Pour les comptables.", manifest });
    const notReady = await lr(repo.dir, "create-pr", "--key", owner.key, "--dry-run");
    expect(notReady.code).toBe(1);
    expect(notReady.err).toContain("n'est pas prête pour la PR : aucun reviewer");
    const reviewer = await join_(owner.uid);
    await ok("publish", "--key", reviewer, "--file", file({ publication: 1, verdict: "approve" }));
    repo.write("src/csv.ts", lines(21));
    repo.commit("pas publié");
    expect((await lr(repo.dir, "create-pr", "--key", owner.key, "--dry-run")).err).toContain("1 commit pas encore publié par l'owner");
    repo.git("reset", "-q", "--hard", "HEAD~1");
    const dry = await ok("create-pr", "--key", owner.key, "--dry-run");
    expect(dry.out).toContain('gh pr create --base main --head feat/csv --title "Export CSV" --body-file <corps>');
    expect(dry.out).toContain(
      "Pour les comptables.\n\nExporte la liste au format CSV.\n\n### Points d'attention\n\n- **Rupture** : Le séparateur passe à la virgule. (`csv`)\n\n" +
        "---\nRelu localement avec LoopReview : 1 publication, 0 fil résolu, approuvé par reviewer 1.",
    );
    expect(dry.out).toContain("la branche feat/csv n'est pas poussée");
    // Sans --dry-run, une branche non poussée est refusée.
    expect((await lr(repo.dir, "create-pr", "--key", owner.key)).err).toContain("git push -u origin feat/csv");
    expect((await lr(repo.dir, "create-pr", "--key", owner.key, "--force")).code).toBe(2);
  });

  it("create-pr refuse une branche qui ne contient plus la tête publiée", async () => {
    const owner = await create();
    const reviewer = await join_(owner.uid);
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    const fixSha = repo.commit("fix");
    await ok("publish", "--key", owner.key, "--file", file({ message: "Correctif." }));
    await ok("publish", "--key", reviewer, "--file", file({ publication: 2, verdict: "approve" }));
    expect((await ok("create-pr", "--key", owner.key, "--dry-run")).code).toBe(0);
    // Branche locale en retard : rien n'est perdu, mais ni PR ni publication.
    repo.git("reset", "-q", "--hard", "HEAD~1");
    const behind = (await lr(repo.dir, "create-pr", "--key", owner.key, "--dry-run")).err;
    expect(behind).toContain(`La branche locale feat/csv est en retard sur la tête publiée. Pour rattraper la tête publiée : git merge --ff-only ${fixSha}.`);
    expect(behind).toContain("Pour annuler un commit publié : rattrapez-la, puis git revert <sha du commit> et lr publish");
    expect((await lr(repo.dir, "publish", "--key", owner.key, "--file", file({ message: "Recul." }))).err).toContain("ferait reculer la revue");
    // Divergence : la tête publiée est perdue.
    repo.write("src/csv.ts", lines(22));
    repo.commit("autre chose");
    const res = await lr(repo.dir, "create-pr", "--key", owner.key, "--dry-run");
    expect(res.code).toBe(1);
    expect(res.err).toMatch(/n'est pas prête pour la PR : la branche ne contient plus la tête publiée \([0-9a-f]{8}, reset ou rebase depuis la publication\) : publiez l'état actuel/);
    // L'ancien champ revision est refusé avec la consigne.
    const old = await lr(repo.dir, "publish", "--key", reviewer, "--file", file({ revision: 1, verdict: "approve" }));
    expect(old.err).toContain("revision : remplacé par publication");
    expect((await ok("publish", "--key", owner.key, "--file", file({ message: "État actuel." }))).out).toContain("Publication 3/5 enregistrée : révision 3");
  });

  it("lr sync reste local sans remote", async () => {
    await create();
    const res = await ok("sync");
    expect(res.out).toContain("Aucun remote origin");
    expect(res.out).toContain("snapshot enregistré");
    expect((await lr(repo.dir, "sync", "--remote", "nope")).err).toContain("Remote inconnu");
  });
});

describe("skills", () => {
  const root = fileURLToPath(new URL("../skills/", import.meta.url));
  const read = (name: string) => readFileSync(join(root, name, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");

  it("ont un en-tête lisible par Claude Code et Codex", () => {
    for (const name of SKILLS) {
      const head = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(read(name));
      expect(head, name).not.toBeNull();
      expect(head![1]).toBe(name);
      expect(head![2]!.length).toBeGreaterThan(40);
    }
  });

  it("ne citent que des commandes et des options qui existent", () => {
    for (const name of SKILLS) {
      const text = read(name);
      const uses = [...text.matchAll(/\blr ([a-z][a-z-]*)((?: +[^\s`|#]+)*)/g)];
      expect(uses.length, name).toBeGreaterThan(5);
      for (const [all, cmd, rest] of uses) {
        expect(COMMAND_NAMES, `${name} : ${all}`).toContain(cmd);
        const allowed = [...Object.keys(COMMAND_OPTIONS[cmd as keyof typeof COMMAND_OPTIONS]), ...COMMON_OPTIONS];
        for (const opt of rest!.match(/--[a-z-]+/g) ?? []) expect(allowed, `${name} : ${all}`).toContain(opt.slice(2));
      }
      expect(text).not.toMatch(/--as\b|--human\b|\blr (open|submit|describe|comment|reply|wait|feedback|guide|push|pull|link|pr)\b/);
    }
  });

  it("s'installent dans --dir, dans ~/.claude ou ~/.codex, et retiennent les cibles", async () => {
    const config = mkdtempSync(join(tmpdir(), "lr-config-"));
    const home = mkdtempSync(join(tmpdir(), "lr-home-"));
    const env = { LR_HOME: config };
    try {
      const dir = join(scratch, "skills");
      const res = await lrWith({ env, home }, repo.dir, "install-skills", "--dir", dir);
      expect(res.code, res.err).toBe(0);
      for (const name of SKILLS) {
        expect(readFileSync(join(dir, name, "SKILL.md"), "utf8")).toBe(readFileSync(join(root, name, "SKILL.md"), "utf8"));
        expect(res.out).toContain(join(dir, name, "SKILL.md"));
      }
      // Une ancienne version est écrasée.
      writeFileSync(join(dir, SKILLS[0]!, "vieux.md"), "x");
      await lrWith({ env, home }, repo.dir, "install-skills", "--dir", dir);
      expect(existsSync(join(dir, SKILLS[0]!, "vieux.md"))).toBe(false);

      const none = await lrWith({ env, home }, repo.dir, "install-skills");
      expect(none.code).toBe(2);
      expect(none.err).toContain("précisez --for claude|codex ou --dir");
      mkdirSync(join(home, ".codex"));
      const auto = await lrWith({ env, home }, scratch, "install-skills", "--json");
      expect(auto.json().written).toEqual(SKILLS.map((s) => join(home, ".codex", "skills", s, "SKILL.md")));
      expect((await lrWith({ env, home }, scratch, "install-skills", "--for", "claude")).code).toBe(0);
      expect(existsSync(join(home, ".claude", "skills", "loopreview-reviewer", "SKILL.md"))).toBe(true);
      expect((await lrWith({ env, home }, scratch, "install-skills", "--for", "vim")).code).toBe(2);
      expect(JSON.parse(readFileSync(join(config, "skills.json"), "utf8")).targets).toEqual([
        dir,
        join(home, ".codex", "skills"),
        join(home, ".claude", "skills"),
      ]);
    } finally {
      rmSync(config, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});
