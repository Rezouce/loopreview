import { createReadStream, existsSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import http from "node:http";
import { extname, join, normalize, sep } from "node:path";
import * as g from "../core/git.ts";
import { extOf } from "../core/manifest.ts";
import { MEDIA_MIME } from "../core/media.ts";
import type { Actor, CommentAction, Kind, RoundScope, Side, ThreadTarget, Verdict } from "../core/model.ts";
import { shownReady } from "../core/approval.ts";
import { browse, type Project, type Projects } from "../core/projects.ts";
import { Notifier, roundEvent, type DeliveryOptions, type ReviewEvent } from "../core/notify.ts";
import { createPr, planPr, type GhRunner } from "../core/pr.ts";
import { ReviewError, Reviews } from "../core/reviews.ts";
import { Share } from "../core/share.ts";
import type { UpdateStatus } from "../core/update.ts";

export interface ServerOptions {
  projects: Projects;
  /** Identité imposée (lr serve --as). Sinon : user.name de git, projet par projet. */
  me?: Actor;
  /** Dossier de l'interface compilée (dist/web). */
  webDir: string | null;
  /** Intervalle de détection des nouveaux commits, en ms (0 pour désactiver). */
  pollMs?: number;
  /** Délais des notifications (les tests les raccourcissent). */
  delivery?: DeliveryOptions;
  /** Lance gh pour « Créer la PR » (les tests le remplacent). */
  gh?: GhRunner;
  /** Vérification des mises à jour de lr serve (absente ou null : désactivée). */
  updates?: { status(): UpdateStatus | null; subscribe(fn: () => void): () => void } | null;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".map": "application/json",
  ...Object.fromEntries(Object.entries(MEDIA_MIME).map(([ext, type]) => [`.${ext}`, type])),
};

const CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; script-src 'self'; frame-ancestors 'none'";

/** Réponse d'une route qui renvoie un fichier plutôt que du JSON. */
class RawFile {
  constructor(
    readonly file: string,
    readonly type: string,
  ) {}
}

/** Un projet chargé : ses revues, l'identité de l'utilisateur et la surveillance de son stockage. */
interface Entry {
  project: Project;
  reviews: Reviews;
  me: Actor;
  watcher: FSWatcher | null;
}

type Handler = (m: RegExpExecArray, body: any, url: URL) => unknown;
type ProjectHandler = (e: Entry, m: RegExpExecArray, body: any, url: URL) => unknown;
/** `readOnly` : un POST qui n'écrit rien (ex. aperçu) ne doit pas signaler de changement. */
type Route<H> = { method: string; pattern: RegExp; handle: H; readOnly?: boolean };

export interface LocalServer {
  server: http.Server;
  /** Diffuse un changement aux pages ouvertes. */
  notify: (project: string | null, id: number | null) => void;
  /** Attend la fin des notifications aux agents en cours (envoyées après la réponse). */
  deliveries: () => Promise<void>;
  close: () => Promise<void>;
}

export function createServer(opts: ServerOptions): LocalServer {
  const { projects } = opts;
  const clients = new Set<http.ServerResponse>();
  const entries = new Map<string, Entry>();
  const num = (s: string | undefined) => Number(s);

  /** `origin` : identifiant de l'onglet qui a écrit (en-tête x-loopreview-client), qui ignore alors le signal. */
  const notify = (project: string | null, id: number | null, origin: string | null = null) => {
    const msg = `event: change\ndata: ${JSON.stringify({ project, id, origin })}\n\n`;
    for (const c of clients) c.write(msg);
  };

  /*
   * Notifications aux agents (§10) : envoyées après l'enregistrement, sans retarder la réponse
   * (un envoi peut prendre 10 s). Leur résultat est dans local.json : un owner injoignable apparaît
   * dans la vue de la revue, d'où le signal de changement à la fin.
   */
  const sending = new Set<Promise<void>>();
  const tell = (pid: string, e: Entry, id: number, ev: ReviewEvent | null) => {
    if (!ev) return;
    const p = new Notifier(e.reviews, opts.delivery)
      .send(id, ev)
      .then(
        (reports) => {
          if (reports.length) notify(pid, id);
        },
        (err) => console.error(err),
      )
      .finally(() => sending.delete(p));
    sending.add(p);
  };

  /* Les agents écrivent via la CLI : on surveille le stockage de chaque projet ouvert. */
  const pending = new Map<string, Set<number>>();
  let timer: NodeJS.Timeout | null = null;
  /*
   * Fichiers de revue que le serveur vient d'écrire lui-même (date et taille) : la surveillance les voit
   * aussi, mais le signal est déjà parti avec l'origine de l'écriture. Sans ce filtre, l'onglet qui a
   * écrit recevrait un second signal, sans origine, et rechargerait toute la revue.
   */
  const ownWrites = new Map<string, string>();
  const stampOf = (file: string) => {
    try {
      const st = statSync(file);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
  };
  const flush = () => {
    timer = null;
    for (const [pid, ids] of pending) for (const id of ids) notify(pid, id);
    pending.clear();
  };

  function entry(pid: string): Entry {
    const cached = entries.get(pid);
    if (cached) return cached;
    const project = projects.require(pid);
    if (!existsSync(project.path)) throw new HttpError(410, `Le dossier ${project.path} n'existe plus.`);
    const reviews = new Reviews(project.path);
    const me = opts.me ?? { name: g.userName(project.path), agent: false };
    let watcher: FSWatcher | null = null;
    try {
      watcher = watch(reviews.store.reviewsDir, (_ev, file) => {
        const id = Number(/^(\d+)\.json$/.exec(String(file ?? ""))?.[1]);
        if (!id) return;
        const path = join(reviews.store.reviewsDir, `${id}.json`);
        const own = ownWrites.get(path);
        if (own !== undefined && own === stampOf(path)) return;
        const set = pending.get(pid) ?? new Set<number>();
        set.add(id);
        pending.set(pid, set);
        timer ??= setTimeout(flush, 120);
      });
    } catch {}
    const e: Entry = { project, reviews, me, watcher };
    entries.set(pid, e);
    return e;
  }

  function projectInfo(p: Project) {
    const empty = { ...p, missing: true, branch: null as string | null, open: 0, needsHuman: 0, ready: 0 };
    if (!existsSync(p.path)) return empty;
    try {
      const reviews = new Reviews(p.path);
      const list = reviews.list().filter((r) => r.state === "open").map((r) => reviews.summary(r));
      return {
        ...p,
        missing: false,
        branch: g.currentBranch(p.path),
        open: list.length,
        needsHuman: list.filter((s) => s.needsHuman).length,
        // Même règle que l'interface : pas « prête » avec une branche introuvable ou en retard.
        ready: list.filter(shownReady).length,
      };
    } catch {
      return empty;
    }
  }

  const global: Route<Handler>[] = [
    { method: "GET", pattern: /^\/api\/projects$/, handle: () => projects.list().map(projectInfo) },
    {
      method: "POST",
      pattern: /^\/api\/projects$/,
      handle: (_m, b) => {
        const { project, existing } = projects.add(req(b.path, "path"));
        return { project: projectInfo(project), existing };
      },
    },
    {
      method: "DELETE",
      pattern: /^\/api\/projects\/([0-9a-f]+)$/,
      handle: (m) => {
        projects.remove(m[1]!);
        entries.get(m[1]!)?.watcher?.close();
        entries.delete(m[1]!);
        return { ok: true };
      },
    },
    { method: "GET", pattern: /^\/api\/fs$/, handle: (_m, _b, url) => browse(url.searchParams.get("path") ?? undefined) },
    // Bandeau « nouvelle version » : null tant que rien n'est connu, ou si la vérification est désactivée.
    { method: "GET", pattern: /^\/api\/update$/, handle: () => opts.updates?.status() ?? null },
  ];

  const scoped: Route<ProjectHandler>[] = [
    { method: "GET", pattern: /^\/me$/, handle: (e) => ({ me: e.me, project: projectInfo(e.project) }) },
    {
      method: "GET",
      pattern: /^\/branches$/,
      handle: (e) => ({ branches: g.branches(e.project.path), current: g.currentBranch(e.project.path), defaultBase: g.defaultBase(e.project.path) }),
    },
    { method: "GET", pattern: /^\/reviews$/, handle: (e) => e.reviews.summaries() },
    {
      // Bouton « Synchroniser » : pull, puis push de toutes les revues.
      method: "POST",
      pattern: /^\/sync$/,
      handle: (e) => {
        const notifier = new Notifier(e.reviews, opts.delivery);
        const before = notifier.marks();
        const { remote, pulled, pushed } = new Share(e.reviews).sync();
        // Comme lr sync : les participants de cette machine apprennent ce qui est arrivé d'ailleurs.
        const p = notifier
          .afterImport(before)
          .then(() => {}, (err) => console.error(err))
          .finally(() => sending.delete(p));
        sending.add(p);
        return {
          remote,
          imported: pulled?.imported.length ?? 0,
          updated: (pulled?.updated.length ?? 0) + pushed.results.filter((x) => x.merged).length,
          pushed: pushed.results.filter((x) => x.pushed).length,
          saved: pushed.results.filter((x) => x.written).length,
          errors: [...(pulled?.errors ?? []), ...pushed.errors.map((x) => ({ uid: x.uid, message: `#${x.id} non poussée : ${x.message}` }))],
        };
      },
    },
    {
      method: "POST",
      pattern: /^\/reviews$/,
      handle: (e, _m, b) => {
        const { review, existing } = e.reviews.open({
          base: str(b.base),
          head: str(b.head),
          title: str(b.title),
          description: str(b.description),
          maxRounds: b.maxRounds === undefined ? undefined : Number(b.maxRounds),
          author: b.author === undefined || b.author === null ? e.me : authorOf(b.author),
        });
        return { id: review.id, existing };
      },
    },
    { method: "GET", pattern: /^\/reviews\/(\d+)$/, handle: (e, m) => e.reviews.view(num(m[1]), e.me) },
    {
      method: "PATCH",
      pattern: /^\/reviews\/(\d+)$/,
      handle: (e, m, b) => {
        const id = num(m[1]);
        if ((b.state === "open" || b.state === "closed") && e.reviews.get(id).state !== b.state) {
          e.reviews.setState(id, b.state);
          // Fermer : l'owner et les reviewers actifs ; rouvrir : l'owner.
          tell(e.project.id, e, id, { event: b.state === "closed" ? "closed" : "reopened", by: e.me.name });
        }
        e.reviews.update(id, {
          title: str(b.title),
          description: str(b.description),
          maxRounds: b.maxRounds === undefined ? undefined : Number(b.maxRounds),
        });
        return { ok: true };
      },
    },
    {
      method: "GET",
      pattern: /^\/reviews\/(\d+)\/file$/,
      handle: (e, m, _b, url) => {
        const path = url.searchParams.get("path");
        if (!path) throw new HttpError(400, "Paramètre path manquant.");
        const side = (url.searchParams.get("side") ?? "new") as Side;
        const rev = url.searchParams.get("rev");
        return { lines: e.reviews.fileLines(num(m[1]), path, side, rev ? Number(rev) : undefined) };
      },
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/threads$/,
      handle: (e, m, b) => {
        // Fil ciblé : la forme de `target` est vérifiée par le cœur.
        if (b.target !== undefined && b.target !== null) {
          return e.reviews.addThread(num(m[1]), e.me, {
            target: b.target as ThreadTarget,
            kind: b.kind as Kind | undefined,
            body: str(b.body) ?? "",
            suggestion: str(b.suggestion),
            quote: str(b.quote),
          });
        }
        return e.reviews.addThread(num(m[1]), e.me, {
          path: req(b.path, "path"),
          side: b.side as Side | undefined,
          start: Number(b.start),
          end: b.end === undefined ? undefined : Number(b.end),
          kind: b.kind as Kind | undefined,
          body: str(b.body) ?? "",
          suggestion: str(b.suggestion),
          quote: str(b.quote),
          revision: b.revision === undefined || b.revision === null ? undefined : Number(b.revision),
        });
      },
    },
    {
      method: "PATCH",
      pattern: /^\/reviews\/(\d+)\/threads\/(\d+)$/,
      handle: (e, m, b) =>
        e.reviews.editThread(num(m[1]), num(m[2]), e.me, {
          body: str(b.body),
          kind: b.kind as Kind | undefined,
          suggestion: b.suggestion === null ? null : str(b.suggestion),
        }),
    },
    {
      method: "DELETE",
      pattern: /^\/reviews\/(\d+)\/threads\/(\d+)$/,
      handle: (e, m) => (e.reviews.deleteThread(num(m[1]), num(m[2]), e.me), { ok: true }),
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/threads\/(\d+)\/comments$/,
      handle: (e, m, b) =>
        e.reviews.reply(num(m[1]), num(m[2]), e.me, {
          body: str(b.body),
          action: b.action as CommentAction | undefined,
          suggestion: str(b.suggestion),
        }),
    },
    {
      method: "DELETE",
      pattern: /^\/reviews\/(\d+)\/threads\/(\d+)\/comments\/(\d+)$/,
      handle: (e, m) => (e.reviews.deleteComment(num(m[1]), num(m[2]), num(m[3]), e.me), { ok: true }),
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/viewed$/,
      handle: (e, m, b) => (e.reviews.setViewed(num(m[1]), e.me, req(b.path, "path"), b.blob ? String(b.blob) : null), { ok: true }),
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/preview$/,
      readOnly: true,
      handle: (e, m, b) => ({
        markdown: e.reviews.preview(num(m[1]), e.me, b.verdict as Verdict | undefined, str(b.body) ?? "", str(b.scope) as RoundScope | undefined),
      }),
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/submit$/,
      handle: (e, m, b) => {
        const id = num(m[1]);
        const round = e.reviews.submit(id, e.me, { verdict: b.verdict as Verdict | undefined, body: str(b.body), scope: str(b.scope) as RoundScope | undefined });
        // La revue d'un humain prévient l'owner, comme celle d'un reviewer.
        tell(e.project.id, e, id, roundEvent(e.reviews.get(id), round));
        return round;
      },
    },
    {
      // Décision humaine (§5) : approuver la dernière publication. L'owner est prévenu (événement approved).
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/approve$/,
      handle: (e, m, b) => {
        const id = num(m[1]);
        // La publication que l'humain a sous les yeux : refusée si l'owner a publié depuis.
        const round = e.reviews.approve(id, e.me, req(b.publication, "publication"), str(b.body) ?? "");
        tell(e.project.id, e, id, roundEvent(e.reviews.get(id), round));
        return round;
      },
    },
    {
      // Décision humaine (§5) : relancer les revues. L'owner est prévenu pour lancer de nouveaux reviewers.
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/relaunch$/,
      handle: (e, m) => {
        const id = num(m[1]);
        const r = e.reviews.relaunch(id);
        tell(e.project.id, e, id, { event: "relaunched", by: e.me.name, at: r.relaunchedAt! });
        return { relaunchedAt: r.relaunchedAt };
      },
    },
    {
      // Aperçu de la PR (lr create-pr --dry-run) : commande, corps, et ce qui manque à la branche.
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/pr\/preview$/,
      readOnly: true,
      handle: (e, m) => {
        const plan = planPr(e.reviews, e.reviews.get(num(m[1])));
        return { command: plan.command, body: plan.body, notPushed: plan.notPushed };
      },
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/pr$/,
      handle: (e, m) => createPr(e.reviews, e.reviews.get(num(m[1])), opts.gh),
    },
    {
      // Branche disparue : les branches locales auxquelles rattacher la revue.
      method: "GET",
      pattern: /^\/reviews\/(\d+)\/branches$/,
      handle: (e, m) => ({ branches: e.reviews.linkCandidates(num(m[1])), current: g.currentBranch(e.project.path) }),
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/link$/,
      handle: (e, m, b) => ({ head: e.reviews.link(num(m[1]), req(b.branch, "branch")).head }),
    },
    {
      method: "GET",
      pattern: /^\/reviews\/(\d+)\/media\/([^/]+)$/,
      // L'identifiant est vérifié par le cœur (`^[0-9a-f]{12}\.(png|jpe?g|…)$`) avant tout accès disque.
      handle: (e, m) => {
        const file = e.reviews.mediaFile(num(m[1]), m[2]!);
        return new RawFile(file, MEDIA_MIME[extOf(file)] ?? "application/octet-stream");
      },
    },
    {
      method: "GET",
      pattern: /^\/reviews\/(\d+)\/rounds\/(\d+)\/feedback$/,
      handle: (e, m) => ({ markdown: e.reviews.roundFeedback(num(m[1]), num(m[2])) }),
    },
  ];

  const server = http.createServer(async (rq, rs) => {
    try {
      const host = rq.headers.host ?? "";
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) throw new HttpError(403, "Hôte refusé.");
      const url = new URL(rq.url ?? "/", `http://${host}`);
      const method = rq.method ?? "GET";

      if (url.pathname === "/api/events") {
        rs.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        rs.write(": ok\n\n");
        clients.add(rs);
        rq.on("close", () => clients.delete(rs));
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        if (method !== "GET" && rq.headers["x-loopreview"] !== "1") throw new HttpError(403, "En-tête x-loopreview manquant.");
        const body = method === "GET" || method === "DELETE" ? {} : await readJson(rq);
        const pm = /^\/api\/p\/([0-9a-f]+)(\/.*)$/.exec(url.pathname);
        let result: unknown;
        let changed: [string | null, number | null] = [null, null];
        let readOnly = method === "GET";
        if (pm) {
          const rest = pm[2]!;
          const route = scoped.find((r) => r.method === method && r.pattern.test(rest));
          if (!route) throw new HttpError(404, "Route inconnue.");
          result = route.handle(entry(pm[1]!), route.pattern.exec(rest)!, body, url);
          changed = [pm[1]!, Number(/^\/reviews\/(\d+)/.exec(rest)?.[1]) || null];
          readOnly ||= !!route.readOnly;
        } else {
          const route = global.find((r) => r.method === method && r.pattern.test(url.pathname));
          if (!route) throw new HttpError(404, "Route inconnue.");
          result = route.handle(route.pattern.exec(url.pathname)!, body, url);
          readOnly ||= !!route.readOnly;
        }
        if (result instanceof RawFile) return sendFile(rq, rs, result);
        send(rs, 200, result);
        if (!readOnly) {
          const [cp, cid] = changed;
          // Une création n'a pas encore de numéro dans l'adresse : il est dans la réponse.
          const created = (result as { id?: unknown } | null)?.id;
          const rid = cid ?? (typeof created === "number" ? created : null);
          const e = cp && rid ? entries.get(cp) : undefined;
          if (e) {
            const path = join(e.reviews.store.reviewsDir, `${rid}.json`);
            const st = stampOf(path);
            if (st) ownWrites.set(path, st);
          }
          const origin = rq.headers["x-loopreview-client"];
          notify(cp, cid, typeof origin === "string" && /^[a-z0-9]{1,32}$/.test(origin) ? origin : null);
        }
        return;
      }

      if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "Méthode refusée.");
      serveStatic(opts.webDir, url.pathname, rs);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e instanceof ReviewError ? e.status : e instanceof g.GitError ? 400 : 500;
      if (status === 500) console.error(e);
      if (!rs.headersSent) send(rs, status, { error: (e as Error).message });
      else rs.end();
    }
  });

  /* Nouveaux commits : on compare les têtes de branches des projets ouverts. */
  const seen = new Map<string, string>();
  const poll =
    opts.pollMs === 0
      ? null
      : setInterval(() => {
          if (!clients.size) return;
          for (const [pid, e] of entries) {
            try {
              const heads = g.branchHeads(e.project.path);
              for (const r of e.reviews.list()) {
                if (r.state !== "open") continue;
                const head = heads.get(r.head);
                const key = `${pid}:${r.id}`;
                const known = seen.get(key) ?? r.revisions.at(-1)!.head;
                if (head) seen.set(key, head);
                if (head && head !== known) notify(pid, r.id);
              }
            } catch {}
          }
        }, opts.pollMs ?? 2500);
  const beat = setInterval(() => {
    for (const c of clients) c.write(": ping\n\n");
  }, 25_000);

  // Nouvelle version connue : les pages ouvertes relisent /api/update.
  const unsubscribe = opts.updates?.subscribe(() => {
    for (const c of clients) c.write("event: update\ndata: {}\n\n");
  });

  return {
    server,
    notify,
    deliveries: async () => {
      while (sending.size) await Promise.all([...sending]);
    },
    close: () =>
      new Promise((resolve) => {
        for (const e of entries.values()) e.watcher?.close();
        if (poll) clearInterval(poll);
        clearInterval(beat);
        unsubscribe?.();
        if (timer) clearTimeout(timer);
        for (const c of clients) c.end();
        clients.clear();
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

/** Auteur de la branche choisi dans l'interface (souvent un agent). */
function authorOf(v: unknown): Actor {
  const a = v as { name?: unknown; agent?: unknown };
  const name = typeof a?.name === "string" ? a.name.trim() : "";
  if (!name || name.length > 60) throw new HttpError(400, "Nom d'auteur invalide (1 à 60 caractères).");
  return { name, agent: a.agent === true };
}

function str(v: unknown): string | undefined {
  return v === undefined || v === null ? undefined : String(v);
}

function req(v: unknown, name: string): string {
  if (v === undefined || v === null || v === "") throw new HttpError(400, `Champ ${name} manquant.`);
  return String(v);
}

function send(rs: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data ?? null);
  rs.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  rs.end(body);
}

/** Sert un média, avec les requêtes partielles (Range) dont les vidéos ont besoin pour avancer. */
function sendFile(rq: http.IncomingMessage, rs: http.ServerResponse, f: RawFile) {
  const size = statSync(f.file).size;
  const headers = {
    "content-type": f.type,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'",
    // Contenu adressé par son empreinte : il ne change jamais.
    "cache-control": "private, max-age=31536000, immutable",
    "accept-ranges": "bytes",
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(rq.headers.range ?? ""));
  let start = 0;
  let end = size - 1;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), size - 1);
    } else start = Math.max(0, size - Number(range[2]));
    if (start > end) {
      rs.writeHead(416, { "content-range": `bytes */${size}` });
      rs.end();
      return;
    }
    rs.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
  } else rs.writeHead(200, { ...headers, "content-length": size });
  if (size === 0) return void rs.end();
  createReadStream(f.file, { start, end })
    .on("error", () => rs.destroy())
    .pipe(rs);
}

function readJson(rq: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    rq.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 4 * 1024 * 1024) {
        reject(new HttpError(413, "Requête trop volumineuse."));
        rq.destroy();
        return;
      }
      chunks.push(c);
    });
    rq.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(v && typeof v === "object" ? v : {});
      } catch {
        reject(new HttpError(400, "JSON invalide."));
      }
    });
    rq.on("error", reject);
  });
}

function serveStatic(webDir: string | null, pathname: string, rs: http.ServerResponse) {
  if (!webDir || !existsSync(webDir)) throw new HttpError(404, "Interface non compilée : lancez « npm run build ».");
  const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
  const file = normalize(join(webDir, rel));
  if (!file.startsWith(normalize(webDir) + sep) || !existsSync(file)) throw new HttpError(404, "Introuvable.");
  const type = MIME[extname(file)] ?? "application/octet-stream";
  rs.writeHead(200, {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "cache-control": "no-cache",
    ...(type.startsWith("text/html") ? { "content-security-policy": CSP, "referrer-policy": "no-referrer" } : {}),
  });
  rs.end(readFileSync(file));
}

/** Écoute sur 127.0.0.1, en essayant les ports suivants si celui demandé est pris. */
export function listen(server: http.Server, port: number, tries = 20): Promise<number> {
  return new Promise((resolve, reject) => {
    const attempt = (p: number, left: number) => {
      const onError = (e: NodeJS.ErrnoException) => {
        server.off("listening", onListening);
        if (e.code === "EADDRINUSE" && left > 0 && port !== 0) attempt(p + 1, left - 1);
        else reject(e);
      };
      const onListening = () => {
        server.off("error", onError);
        const addr = server.address();
        resolve(typeof addr === "object" && addr ? addr.port : p);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(p, "127.0.0.1");
    };
    attempt(port, tries);
  });
}
