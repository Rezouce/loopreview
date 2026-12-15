// Markdown that quotes text as it is: a fence longer than any run of backticks in it, so the text cannot close it.

/** A fence of backticks longer than any run in `text`, and `min` long at least. */
export const fenceFor = (text: string, min: number) => "`".repeat(Math.max(min, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
