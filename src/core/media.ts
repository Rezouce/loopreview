import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { extOf, MEDIA_ID } from "./manifest.ts";
import type { Manifest } from "./model.ts";

export const MEDIA_WARN_BYTES = 10 * 1024 * 1024;
export const MEDIA_MAX_BYTES = 100 * 1024 * 1024;

export const MEDIA_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
};

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

export function sniff(head: Buffer): string | null {
  const ascii = (from: number, to: number) => head.subarray(from, to).toString("latin1");
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return "gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (ascii(4, 8) === "ftyp") return "mp4";
  if (head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return "webm";
  return null;
}

const family = (ext: string) => (ext === "jpg" ? "jpeg" : ext);

function readHead(file: string): Buffer {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(16);
    const n = readSync(fd, buf, 0, 16, 0);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

export interface MediaCheck {
  error?: string;
  warning?: string;
}

export function inspectMedia(file: string): MediaCheck {
  let size: number;
  try {
    const st = statSync(file);
    if (!st.isFile()) return { error: `${file} is not a file` };
    size = st.size;
  } catch {
    return { error: `file not found: ${file}` };
  }
  if (size > MEDIA_MAX_BYTES) return { error: `${mb(size)}: over the 100 MB limit` };
  const ext = extOf(file);
  let kind: string | null;
  try {
    kind = sniff(readHead(file));
  } catch (e) {
    return { error: `unreadable: ${(e as Error).message}` };
  }
  if (kind !== family(ext)) return { error: `the content of ${file} is not a ${ext} file${kind ? ` (it is a ${kind})` : ""}` };
  return size > MEDIA_WARN_BYTES ? { warning: `${mb(size)}: over 10 MB, consider making the file smaller` } : {};
}

const mediaId = (content: Buffer, ext: string) => `${createHash("sha256").update(content).digest("hex").slice(0, 12)}.${ext}`;

export function storeMedia(file: string, mediaDir: string): string {
  const id = mediaId(readFileSync(file), extOf(file));
  mkdirSync(mediaDir, { recursive: true });
  const dest = join(mediaDir, id);
  if (!existsSync(dest)) copyFileSync(file, dest);
  return id;
}

export const IMAGE_MAX_BYTES = MEDIA_WARN_BYTES;
const IMAGE_EXT: Record<string, string> = { png: "png", jpeg: "jpg", gif: "gif", webp: "webp" };

export function storeImage(content: Buffer, mediaDir: string): { id?: string; error?: string } {
  if (!content.length) return { error: "The image is empty." };
  if (content.length > IMAGE_MAX_BYTES) return { error: `${mb(content.length)}: images are limited to 10 MB.` };
  const ext = IMAGE_EXT[sniff(content.subarray(0, 16)) ?? ""];
  if (!ext) return { error: "Not a PNG, JPEG, GIF or WebP image." };
  const id = mediaId(content, ext);
  mkdirSync(mediaDir, { recursive: true });
  const dest = join(mediaDir, id);
  if (!existsSync(dest)) writeFileSync(dest, content);
  return { id };
}

export const isStoredMedia = (ref: string, mediaDir: string) => MEDIA_ID.test(ref) && existsSync(join(mediaDir, ref));

export function importMedia(m: Manifest, baseDir: string, mediaDir: string): Manifest {
  const out = structuredClone(m);
  for (const x of out.media ?? []) {
    for (const side of ["before", "after"] as const) {
      const ref = x[side];
      if (ref === undefined || isStoredMedia(ref, mediaDir)) continue;
      x[side] = storeMedia(resolve(baseDir, ref), mediaDir);
    }
  }
  return out;
}
