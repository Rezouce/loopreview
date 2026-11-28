export type Obj = Record<string, unknown>;

export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** A value as a validation message quotes it. */
export const show = (v: unknown) => (v === undefined ? "missing" : JSON.stringify(v));
