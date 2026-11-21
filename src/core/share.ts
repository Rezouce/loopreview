import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as g from "./git.ts";
import { MEDIA_ID } from "./manifest.ts";
import type { Review } from "./model.ts";
import { ReviewError, type Reviews } from "./reviews.ts";
import { contentKey, exportReview, mergeInto, parseSnapshot, reviewFromSnapshot, snapshotFiles, SyncError, UID, type Snapshot } from "./sync.ts";

/**
 * Sharing reviews through git: each review has a snapshot commit on refs/loopreview/<uid>, written
 * with plumbing commands (hash-object, mktree, commit-tree, update-ref) without ever touching the
 * working tree or the index. Remote refs are fetched into refs/loopreview-remotes/<remote>/.
 */

export const localRef = (uid: string) => `refs/loopreview/${uid}`;
export const remoteRef = (remote: string, uid: string) => `refs/loopreview-remotes/${remote}/${uid}`;

export interface PushResult {
  id: number;
  uid: string;
  /** Commit of the local ref after the operation. */
  commit: string;
  /** A new snapshot commit was written locally. */
  written: boolean;
  /** The remote snapshot had something new: it was merged into the local review. */
  merged: boolean;
  /** The ref was pushed to the remote. */
  pushed: boolean;
}

export interface PushReport {
  remote: string | null;
  results: PushResult[];
  /** Reviews that could not be pushed (unreadable remote snapshot, rejected by the remote…): the others are pushed anyway. */
  errors: { id: number; uid: string; message: string }[];
}

export interface PullReport {
  remote: string;
  imported: { id: number; uid: string }[];
  updated: { id: number; uid: string }[];
  unchanged: number;
  errors: { uid: string; message: string }[];
}

export interface SyncReport {
  remote: string | null;
  /** Null without a remote. */
  pulled: PullReport | null;
  pushed: PushReport;
}

export interface RemoteOptions {
  remote?: string;
  noRemote?: boolean;
}

interface ReadSnapshot {
  snapshot: Snapshot;
  /** Media id → blob. */
  media: Map<string, string>;
}

export class Share {
  private format: "sha1" | "sha256" | null = null;

  constructor(readonly reviews: Reviews) {}

  private get root() {
    return this.reviews.root;
  }

  private get store() {
    return this.reviews.store;
  }

  /** The remote to use: the one requested (which must exist), otherwise origin if it exists, otherwise none. */
  remote(opts: RemoteOptions = {}): string | null {
    if (opts.noRemote) return null;
    const list = g.remotes(this.root);
    if (opts.remote !== undefined) {
      if (!list.includes(opts.remote)) throw new ReviewError(`Unknown remote: ${opts.remote} (remotes: ${list.join(", ") || "none"}).`, 404);
      return opts.remote;
    }
    return list.includes("origin") ? "origin" : null;
  }

  /** Fetches all the remote's shared reviews into refs/loopreview-remotes/<remote>/. */
  fetch(remote: string): void {
    g.git(this.root, ["fetch", "--quiet", "--no-tags", remote, `+refs/loopreview/*:refs/loopreview-remotes/${remote}/*`]);
  }

  /* ---------- writing ---------- */

  private objectFormat(): "sha1" | "sha256" {
    if (!this.format) {
      let out = "sha1";
      try {
        out = g.git(this.root, ["rev-parse", "--show-object-format"]).trim();
      } catch {}
      this.format = out === "sha256" ? "sha256" : "sha1";
    }
    return this.format;
  }

  /** A blob's git id, computed here so hash-object only runs on new blobs. */
  private blobId(content: Buffer): string {
    return createHash(this.objectFormat()).update(`blob ${content.length}\0`).update(content).digest("hex");
  }

  /** Tree of the review's snapshot (same shared content, same tree). */
  writeTree(r: Review): string {
    const snap = exportReview(r);
    const files: [string, Buffer][] = [...snapshotFiles(snap)].map(([p, c]) => [p, Buffer.from(c, "utf8")]);
    const mediaDir = this.store.mediaDir(r.id);
    for (const id of snap.media) {
      const file = join(mediaDir, id);
      if (existsSync(file)) files.push([`media/${id}`, readFileSync(file)]);
    }
    const ids = files.map(([, content]) => this.blobId(content));
    const have = g.existingObjects(this.root, ids);
    files.forEach(([, content], i) => {
      if (have.has(ids[i]!)) return;
      ids[i] = g.git(this.root, ["hash-object", "-w", "--stdin"], content).trim();
    });
    const top: string[] = [];
    const dirs = new Map<string, string[]>();
    files.forEach(([path], i) => {
      const slash = path.indexOf("/");
      const line = (name: string) => `100644 blob ${ids[i]}\t${name}`;
      if (slash < 0) top.push(line(path));
      else {
        const dir = path.slice(0, slash);
        dirs.set(dir, [...(dirs.get(dir) ?? []), line(path.slice(slash + 1))]);
      }
    });
    for (const [dir, lines] of dirs) {
      const tree = g.git(this.root, ["mktree"], lines.join("\n") + "\n").trim();
      top.push(`040000 tree ${tree}\t${dir}`);
    }
    return g.git(this.root, ["mktree"], top.join("\n") + "\n").trim();
  }

  private treeOf(commit: string): string {
    return g.git(this.root, ["rev-parse", `${commit}^{tree}`]).trim();
  }

  private commit(tree: string, parents: string[], r: Review): string {
    const name = g.configValue(this.root, "user.name") ?? g.userName(this.root);
    const email = g.configValue(this.root, "user.email") ?? "loopreview@localhost";
    const env = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
    const args = ["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", `LoopReview ${r.uid}: ${r.title}`];
    return g.git(this.root, args, undefined, env).trim();
  }

  /** Updates the ref only if it still equals `old` (missing if null). */
  private updateRef(ref: string, value: string, old: string | null) {
    g.git(this.root, ["update-ref", "-m", "loopreview", ref, value, old ?? ""]);
  }

  /* ---------- reading and import ---------- */

  readSnapshot(commit: string): ReadSnapshot {
    const out = g.git(this.root, ["ls-tree", "-r", "-z", commit]);
    const entries = out
      .split("\0")
      .filter(Boolean)
      .map((e) => {
        const tab = e.indexOf("\t");
        const [mode, type, sha] = e.slice(0, tab).split(" ");
        return { mode: mode!, type: type!, sha: sha!, path: e.slice(tab + 1) };
      })
      .filter((e) => e.type === "blob");
    const json = entries.filter((e) => e.path.endsWith(".json"));
    const blobs = g.catBlobs(this.root, json.map((e) => e.sha));
    const files = new Map(json.map((e) => [e.path, blobs.get(e.sha)?.toString("utf8") ?? ""]));
    const media = new Map<string, string>();
    for (const e of entries) {
      const m = /^media\/([^/]+)$/.exec(e.path);
      if (m && MEDIA_ID.test(m[1]!)) media.set(m[1]!, e.sha);
    }
    return { snapshot: parseSnapshot(files, [...media.keys()]), media };
  }

  /** Copies the media missing from the review's folder, after checking their hash. */
  private copyMedia(id: number, media: Map<string, string>) {
    const dir = this.store.mediaDir(id);
    const missing = [...media].filter(([mid]) => !existsSync(join(dir, mid)));
    if (!missing.length) return;
    const blobs = g.catBlobs(this.root, missing.map(([, sha]) => sha));
    mkdirSync(dir, { recursive: true });
    for (const [mid, sha] of missing) {
      const content = blobs.get(sha);
      // A media id is the start of its sha-256: a file that does not match is ignored.
      if (!content || createHash("sha256").update(content).digest("hex").slice(0, 12) !== mid.slice(0, 12)) continue;
      const tmp = join(dir, `${mid}.${process.pid}.tmp`);
      writeFileSync(tmp, content);
      renameSync(tmp, join(dir, mid));
    }
  }

  /** Imports a snapshot commit: creates the review if its uid is unknown here, otherwise merges. */
  importCommit(commit: string, uid?: string): { id: number; uid: string; created: boolean; changed: boolean } {
    const { snapshot, media } = this.readSnapshot(commit);
    const suid = snapshot.review.uid;
    if (uid && suid !== uid) throw new SyncError(`Invalid snapshot: refs/loopreview/${uid} contains review ${suid}.`);
    const found = this.store.list().find((r) => r.uid === suid);
    if (!found) {
      const r = this.store.create((id) => reviewFromSnapshot(id, snapshot));
      this.copyMedia(r.id, media);
      return { id: r.id, uid: suid, created: true, changed: true };
    }
    this.copyMedia(found.id, media);
    const changed = this.store.modify(found.id, (r) => {
      const before = contentKey(r);
      mergeInto(r, snapshot);
      return contentKey(r) !== before;
    });
    return { id: found.id, uid: suid, created: false, changed };
  }

  /* ---------- commands ---------- */

  /**
   * Push: writes the snapshot (parent: the local ref), then, with a remote, fetches the remote
   * ref; if it is not an ancestor of the local ref, imports its content and writes a snapshot
   * with two parents before pushing.
   */
  push(ids: number[], opts: RemoteOptions & { fetched?: boolean } = {}): PushReport {
    const remote = this.remote(opts);
    if (remote && !opts.fetched) this.fetch(remote);
    const results: PushResult[] = [];
    const errors: PushReport["errors"] = [];
    for (const id of ids) {
      try {
        results.push(this.pushOne(id, remote));
      } catch (e) {
        if (!(e instanceof Error)) throw e;
        errors.push({ id, uid: this.reviews.store.get(id)?.uid ?? "", message: e.message });
      }
    }
    return { remote, results, errors };
  }

  private pushOne(id: number, remote: string | null): PushResult {
    let written = false;
    let merged = false;
    for (let attempt = 0; ; attempt++) {
      const r = this.reviews.get(id);
      const ref = localRef(r.uid);
      let local = g.readRef(this.root, ref);
      const tree = this.writeTree(r);
      // Unchanged review: same tree, no empty commit.
      if (!local || this.treeOf(local) !== tree) {
        const c = this.commit(tree, local ? [local] : [], r);
        this.updateRef(ref, c, local);
        local = c;
        written = true;
      }
      const result = (pushed: boolean): PushResult => ({ id, uid: r.uid, commit: local!, written, merged, pushed });
      if (!remote) return result(false);
      const theirs = g.readRef(this.root, remoteRef(remote, r.uid));
      if (theirs && theirs !== local && !g.isAncestor(this.root, theirs, local)) {
        this.importCommit(theirs, r.uid);
        const tree2 = this.writeTree(this.reviews.get(id));
        const next = tree2 === this.treeOf(theirs) && g.isAncestor(this.root, local, theirs) ? theirs : this.commit(tree2, [local, theirs], r);
        this.updateRef(ref, next, local);
        local = next;
        merged = true;
      }
      if (theirs === local) return result(false);
      try {
        g.git(this.root, ["push", "--quiet", remote, `${local}:${ref}`]);
        return result(true);
      } catch (e) {
        // Someone pushed in the meantime: fetch, merge and try again.
        if (attempt >= 2 || !(e instanceof g.GitError)) throw e;
        this.fetch(remote);
      }
    }
  }

  /** Pull: fetches the remote's snapshots and imports each one (created if the uid is unknown). */
  pull(opts: RemoteOptions = {}): PullReport {
    const remote = this.remote(opts);
    if (!remote) throw new ReviewError("No origin remote: pass --remote <name>.", 400);
    this.fetch(remote);
    const prefix = `refs/loopreview-remotes/${remote}/`;
    const refs = g
      .git(this.root, ["for-each-ref", "--format=%(refname) %(objectname)", prefix.slice(0, -1)])
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(" ") as [string, string]);
    const report: PullReport = { remote, imported: [], updated: [], unchanged: 0, errors: [] };
    for (const [name, sha] of refs) {
      const uid = name.slice(prefix.length);
      if (!UID.test(uid)) continue;
      try {
        const res = this.importCommit(sha, uid);
        if (res.created) report.imported.push({ id: res.id, uid });
        else if (res.changed) report.updated.push({ id: res.id, uid });
        else report.unchanged++;
        this.fastForward(res.id, uid, sha);
      } catch (e) {
        if (!(e instanceof SyncError || e instanceof g.GitError || e instanceof ReviewError)) throw e;
        report.errors.push({ uid, message: e.message });
      }
    }
    return report;
  }

  /**
   * lr sync and the "Sync" button: pull, then push every review. Without a remote (no origin and
   * none requested), the snapshots are only written locally.
   */
  sync(opts: { remote?: string } = {}): SyncReport {
    const remote = this.remote(opts);
    const pulled = remote ? this.pull({ remote }) : null;
    const ids = this.reviews.list().map((r) => r.id).sort((a, b) => a - b);
    const pushed = this.push(ids, remote ? { remote, fetched: true } : { noRemote: true });
    return { remote, pulled, pushed };
  }

  /** After an import, the local ref moves forward to the remote snapshot if the local review has nothing more. */
  private fastForward(id: number, uid: string, theirs: string) {
    const ref = localRef(uid);
    const local = g.readRef(this.root, ref);
    if (local === theirs || (local && !g.isAncestor(this.root, local, theirs))) return;
    if (this.writeTree(this.store.require(id)) !== this.treeOf(theirs)) return;
    this.updateRef(ref, theirs, local);
  }
}
