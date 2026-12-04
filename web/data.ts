// Reads the evaluation a page holds: plain JSON, or gzipped in base64 (see src/core/page.ts).

import { GZIP_TYPE } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";

/** The page's data, from its element's type and text. */
export async function decodePageData(type: string | null, text: string): Promise<PageData> {
  if (type !== GZIP_TYPE) return JSON.parse(text) as PageData;
  const bytes = Uint8Array.from(atob(text.trim()), (c) => c.charCodeAt(0));
  const json = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  return JSON.parse(json) as PageData;
}
