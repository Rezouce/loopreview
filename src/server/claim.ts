// What `lr serve` finds on its port before it listens, and how it takes the port over.
//
// The links lr prints all point at the default port, so a server left running there from an older
// build keeps answering them with its old code: Node loaded that code when it started, and an
// update on disk does not reach it. `lr serve` therefore asks whoever holds the port what it is.

import type { ServerInfo } from "./server.ts";

export type Occupant =
  /** Nothing listens on the port. */
  | { kind: "free" }
  /** A LoopReview server that answers GET /api/server. */
  | { kind: "loopreview"; info: ServerInfo }
  /** A LoopReview server from before GET /api/server: it cannot be stopped from here. */
  | { kind: "legacy" }
  /** Something else. */
  | { kind: "foreign" };

const TIMEOUT_MS = 2000;

const at = (port: number, path: string) => `http://127.0.0.1:${port}${path}`;

function refused(e: unknown): boolean {
  const cause = (e as { cause?: { code?: string } })?.cause;
  return cause?.code === "ECONNREFUSED";
}

/** Who listens on 127.0.0.1:port. */
export async function occupant(port: number): Promise<Occupant> {
  let status: number;
  let body: unknown;
  try {
    const res = await fetch(at(port, "/api/server"), { signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = res.status;
    body = (res.headers.get("content-type") ?? "").startsWith("application/json") ? await res.json().catch(() => undefined) : undefined;
  } catch (e) {
    return refused(e) ? { kind: "free" } : { kind: "foreign" };
  }
  if (status === 200 && (body as ServerInfo | undefined)?.app === "loopreview") return { kind: "loopreview", info: body as ServerInfo };
  // Older servers have no /api/server: they answer it with their own JSON 404.
  if (status === 404 && (body as { error?: unknown } | undefined)?.error === "Unknown route.") return { kind: "legacy" };
  return { kind: "foreign" };
}

/** Asks the LoopReview server on the port to stop, and waits until the port is free. */
export async function stopServer(port: number, waitMs = 10_000): Promise<boolean> {
  try {
    const res = await fetch(at(port, "/api/server/stop"), { method: "POST", headers: { "x-loopreview": "1" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return false;
  } catch {
    return false;
  }
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    if ((await occupant(port)).kind === "free") return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
