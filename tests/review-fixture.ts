import type { Actor, Participant, Review, Round, Verdict } from "../src/core/model.ts";

export const at = (min: number) => new Date(Date.UTC(2026, 10, 20, 10, min)).toISOString();
export const human: Actor = { name: "Human", agent: false };

export function review(): Review {
  return {
    id: 1,
    uid: "rrrrrrrrrr",
    title: "Export CSV",
    description: "",
    base: "main",
    head: "feat",
    author: { name: "owner", agent: true, pid: "oooooooooo" },
    state: "open",
    maxRounds: 5,
    autoApprove: true,
    createdAt: at(0),
    updatedAt: at(0),
    revisions: [{ n: 1, head: "a".repeat(40), base: "b".repeat(40), at: at(0) }],
    threads: [],
    rounds: [],
    manifests: [],
    participants: [{ pid: "oooooooooo", role: "owner", name: "owner", agent: true, joinedAt: at(0) }],
    viewed: {},
    nextId: 1,
  };
}

let clock = 0;
export const tick = () => at(++clock);
export function round(r: Review, author: Actor, o: Partial<Round>): Round {
  const x: Round = {
    id: r.nextId++,
    uid: `u${String(r.nextId).padStart(9, "0")}`,
    author,
    role: "reviewer",
    verdict: "comment",
    body: "",
    at: at(++clock),
    revision: r.revisions.at(-1)!.n,
    threadIds: [],
    commentRefs: [],
    ...o,
  };
  r.rounds.push(x);
  return x;
}

export const owner = (r: Review) => r.participants[0]!;
export const publish = (r: Review, o: Partial<Round> = {}) => round(r, { name: "owner", agent: true, pid: owner(r).pid }, { role: "author", ...o });

export function join(r: Review, name: string, o: Partial<Participant> = {}): Participant {
  const p: Participant = { pid: `p${name.replace(/\W/g, "").padEnd(9, "x").slice(0, 9)}`, role: "reviewer", name, agent: true, joinedAt: at(++clock), ...o };
  r.participants.push(p);
  return p;
}

export const verdict = (r: Review, p: Participant, v: Verdict, pub = r.rounds.filter((x) => x.role === "author").at(-1)!, o: Partial<Round> = {}) =>
  round(r, { name: p.name, agent: true, pid: p.pid }, { verdict: v, publication: pub.uid, ...o });

