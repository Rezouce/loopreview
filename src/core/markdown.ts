/** A fence of backticks longer than any run in `text`, so that the text cannot close it, and `min` long at least. */
export const fenceFor = (text: string, min: number) => "`".repeat(Math.max(min, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
