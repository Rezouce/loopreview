import { buildContext } from "./context.ts";
import * as g from "./git.ts";
import { notifyLabel, type KeyRef } from "./keys.ts";
import type { LocalKey, Participant, Review, Round, Uid } from "./model.ts";
import {
  eventId,
  hooks,
  planDeliveries,
  recipients,
  roundEvent,
  type Delivery,
  type DeliveryReport,
  type DeliveryResult,
  type LocalKeys,
  type PlannedDelivery,
  type ReviewEvent,
} from "./notify.ts";
import { prBlocked } from "./approval.ts";
import { createPr, type GhRunner } from "./pr.ts";
import type { Reviews } from "./reviews.ts";

export type Produced = ReviewEvent | { event: "round"; round: Round };

export interface Events {
  review: number;
  send: Produced[];
  received?: Uid[];
  imported?: true;
}

export class Dispatcher {
  private tails = new Map<number, Promise<unknown>>();

  /**
   * `gh` lets the dispatcher create the PR itself when a write makes the review ready and the human asked for it
   * ("Create the PR once ready"): it pushes the branch, runs gh, then shares the review. Without it (tests, imported
   * events), the owner is left to create it, as its next step says.
   */
  constructor(
    readonly reviews: Reviews,
    readonly delivery: Delivery = hooks(),
    readonly gh: GhRunner | null = null,
  ) {}

  private get store() {
    return this.reviews.store;
  }

  dispatch(batch: Events | Events[]): Promise<DeliveryReport[]> {
    return Promise.all([batch].flat().map((x) => this.queue(x))).then((all) => all.flat());
  }

  later(batch: Events | Events[]): Promise<DeliveryReport[]> {
    return g.outsideRefs(() => this.dispatch(batch));
  }

  private queue(x: Events): Promise<DeliveryReport[]> {
    const job = (this.tails.get(x.review) ?? Promise.resolve()).then(() => this.run(x));
    const tail = job.catch(() => {});
    this.tails.set(x.review, tail);
    void tail.then(() => {
      if (this.tails.get(x.review) === tail) this.tails.delete(x.review);
    });
    return job;
  }

  private async run(x: Events): Promise<DeliveryReport[]> {
    if (x.imported && !this.localKeys(this.review(x.review)).size) return [];
    if (x.received?.length) this.receive(x.review, x.received);
    // Before the notifications, so that the owner's context already says the PR exists.
    if (!x.imported) this.createPrWhenReady(x.review);
    const reports: DeliveryReport[] = [];
    for (const e of x.send) reports.push(...(await this.send(x.review, e, !!x.imported)));
    return x.imported ? reports.filter((r) => r.status !== "remote") : reports;
  }

  /** The PR the human asked for once the review is ready. A failure leaves it to the owner, whose next step says so. */
  private createPrWhenReady(reviewId: number): void {
    if (!this.gh) return;
    const r = this.review(reviewId);
    if (r.state !== "open" || r.pr) return;
    const s = this.reviews.summary(r);
    if (!s.readyForPr || !s.createPrWhenReady || prBlocked(s)) return;
    try {
      createPr(this.reviews, r, this.gh, { push: true });
    } catch {
      // Nothing recorded: the review stays ready, and the owner is told to create the PR.
    }
  }

  private receive(reviewId: number, rounds: Uid[]) {
    const keys = this.localKeys(this.review(reviewId));
    this.store.updateLocal((d) => {
      for (const { key } of keys.values()) {
        const k = d.keys[key];
        if (k) k.notified = [...new Set([...(k.notified ?? []), ...rounds])];
      }
    });
  }

  private async send(reviewId: number, produced: Produced, imported = false): Promise<DeliveryReport[]> {
    const r = this.review(reviewId);
    const e = produced.event === "round" ? roundEvent(r, produced.round) : produced;
    if (!e) return [];
    const keys = this.localKeys(r);
    const id = eventId(e);
    const wanted = recipients(r, e);
    const targets = id ? this.reserve(wanted, keys, id) : wanted;
    const context = (p: Participant, key: string, local: LocalKey) => this.context(r, p, key, local);
    const unreachable: { pid: Uid; error: string }[] = [];
    const who = (p: Participant) => ({ pid: p.pid, role: p.role, name: p.name });

    const run = async (d: PlannedDelivery): Promise<DeliveryReport[]> => {
      if (d.kind === "remote") return [{ event: e.event, recipient: who(d.to), via: d.via, status: "remote", error: null }];
      const res = await this.delivery(d.notify, d.notification);
      this.record(d.key, res);
      const outcome = { status: res.ok ? ("sent" as const) : ("failed" as const), error: res.ok ? null : res.error };
      if (d.kind === "relay") {
        for (const x of d.relayed) this.record(x.key, res);
        const via = `owner (${notifyLabel(d.notify)})`;
        return d.relayed.map((x) => ({ event: e.event, recipient: who(x.participant), via, ...outcome }));
      }
      const report: DeliveryReport = { event: e.event, recipient: who(d.to), via: notifyLabel(d.notify), ...outcome };
      const asked = e.event === "publication" || (e.event === "rounds" && e.reviewers.includes(d.to.pid));
      if (!res.ok && d.to.role === "reviewer" && asked && this.markUnreachable(r.id, d.to.pid)) {
        unreachable.push({ pid: d.to.pid, error: res.error });
        return [{ ...report, stopped: true }];
      }
      return [report];
    };

    const relay = imported || e.event !== "publication";
    const reports = (await Promise.all(planDeliveries(r, e, targets, keys, context, { relay }).map(run))).flat();
    for (const x of unreachable) reports.push(...(await this.send(r.id, { event: "unreachable", ...x })));
    return reports;
  }

  private review(id: number): Review {
    try {
      return this.reviews.get(id);
    } catch {
      return this.store.require(id);
    }
  }

  private localKeys(r: Review): LocalKeys {
    const out: LocalKeys = new Map();
    for (const [key, local] of Object.entries(this.store.readLocal().keys)) if (local.review === r.uid) out.set(local.pid, { key, local });
    return out;
  }

  private context(r: Review, p: Participant, key: string, local: LocalKey): string {
    try {
      return buildContext(this.reviews, { key, review: r, participant: p, local } satisfies KeyRef).markdown;
    } catch (e) {
      return `Context unavailable here (${(e as Error).message}): run lr resume --key ${key}.`;
    }
  }

  private reserve(wanted: Participant[], keys: LocalKeys, id: string): Participant[] {
    return this.store.updateLocal((d) =>
      wanted.filter((p) => {
        const key = keys.get(p.pid)?.key;
        const k = key ? d.keys[key] : undefined;
        if (!k) return true;
        if ((k.notified ??= []).includes(id)) return false;
        k.notified.push(id);
        return true;
      }),
    );
  }

  private record(key: string, res: DeliveryResult) {
    const now = new Date().toISOString();
    this.store.updateLocal((d) => {
      const k = d.keys[key];
      if (!k) return;
      k.delivery ??= { lastOk: null, lastError: null };
      if (res.ok) {
        k.delivery.lastOk = now;
        k.delivery.lastError = null;
        delete k.delivery.lastErrorAt;
      } else {
        k.delivery.lastError = res.error;
        k.delivery.lastErrorAt = now;
      }
    });
  }

  private markUnreachable(reviewId: number, pid: Uid): boolean {
    return this.store.update(reviewId, (r) => {
      const p = r.participants.find((x) => x.pid === pid);
      if (!p || p.stopped) return false;
      p.stopped = { at: new Date().toISOString(), reason: "unreachable" };
      return true;
    });
  }
}
