export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** A Markdown code fence that the quoted text cannot close early. */
export const fence = (s: string) => (s.includes("```") ? "~~~~" : "```");

export const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const shortSha = (sha: string) => sha.slice(0, 8);
