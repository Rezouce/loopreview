// The owner's answers to remarks, as lr respond takes them: checked and normalised here. Pure.

import type { Location, OwnerResponse, ResponseKind } from "./model.ts";
import { RESPONSE_KINDS } from "./model.ts";
import { parseLocation } from "./extracts.ts";
import { isObj, Reader, type ManifestIssue, type Obj } from "./manifest.ts";

const LOCATION_FIELDS = ["path", "line_start", "line_end", "note"];

/**
 * The lines of the branch's head an owner's response points at: where the fix is, or the code that
 * backs a dispute. lr reads their code at the head when it records the response.
 */
function readResponseLocations(r: Reader, o: Obj, path: string, status: ResponseKind): Location[] {
  return r.list(o, "locations", `${path}.locations`, Infinity).flatMap((x, j) => {
    const at = `${path}.locations[${j}]`;
    r.known(x, at, LOCATION_FIELDS);
    const read = parseLocation(x, { side: "head", role: status === "disputed" ? "context" : "change" });
    if (read.issues) {
      r.fail(at, read.issues.join("; "));
      return [];
    }
    return [read.location];
  });
}

/**
 * Checks the owner's answers to remarks, as lr respond takes them: a list of { remark, status, text,
 * locations }. One answer may name several remarks (the same problem raised twice): it answers each.
 */
export function validateResponses(raw: unknown): { responses: OwnerResponse[] | null; issues: ManifestIssue[] } {
  const r = new Reader();
  const list = Array.isArray(raw) ? raw : isObj(raw) && Array.isArray(raw.responses) ? raw.responses : null;
  if (!list) return { responses: null, issues: [{ path: "(root)", message: "must be a list of responses, each { remark, status, text, locations }" }] };
  const answered = new Set<number>();
  const responses = r.list({ responses: list }, "responses", "responses", Infinity).flatMap((o, i) => {
    const path = `responses[${i}]`;
    r.known(o, path, ["remark", "status", "text", "locations"]);
    const ids = Array.isArray(o.remark) ? o.remark : [o.remark];
    if (!ids.length || ids.some((id) => !Number.isInteger(id) || (id as number) < 1)) r.fail(`${path}.remark`, "must be a remark's number, such as 3, or a list of them");
    const status = r.oneOf(o, "status", path, RESPONSE_KINDS, null);
    if (o.status === undefined || o.status === null) r.fail(`${path}.status`, `is required: ${RESPONSE_KINDS.join(" or ")}`);
    const text = r.str(o, "text", path, { required: true });
    const locations = readResponseLocations(r, o, path, status ?? "fixed");
    return ids.filter((id): id is number => Number.isInteger(id) && id > 0).map((remark) => {
      if (answered.has(remark)) r.fail(`${path}.remark`, `${remark} is answered twice`);
      answered.add(remark);
      return { remark, status: status ?? "fixed", text, locations };
    });
  });
  for (const i of r.issues) i.path = i.path.replace(/^\./, "");
  return { responses: r.issues.length ? null : responses, issues: r.issues };
}
