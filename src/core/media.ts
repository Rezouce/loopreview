import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { isBlankImage } from "./blank.ts";
import { extOf, MEDIA_ID } from "./manifest.ts";
import { imageRefs } from "./mediaref.ts";
import type { Manifest, Review } from "./model.ts";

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

export interface Pixels {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** PNG files above this many pixels are not decoded: the blank check is a courtesy, not a cost. */
const PNG_MAX_PIXELS = 40_000_000;
const PNG_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * Decodes a non-interlaced PNG of 8 or 16 bits per channel (any color type) to RGBA, which covers
 * what browsers and screenshot tools write. Anything else (interlaced, 1 to 4 bits, damaged) gives null.
 */
export function decodePng(buf: Buffer): Pixels | null {
  try {
    if (sniff(buf.subarray(0, 8)) !== "png") return null;
    let width = 0, height = 0, depth = 0, type = 0, palette: Buffer | null = null, alpha: Buffer | null = null;
    const idat: Buffer[] = [];
    for (let at = 8; at + 8 <= buf.length; ) {
      const len = buf.readUInt32BE(at);
      const name = buf.toString("latin1", at + 4, at + 8);
      const data = buf.subarray(at + 8, at + 8 + len);
      if (name === "IHDR") {
        [width, height, depth, type] = [data.readUInt32BE(0), data.readUInt32BE(4), data[8]!, data[9]!];
        if (data[12] !== 0 || (depth !== 8 && depth !== 16) || !PNG_CHANNELS[type] || (type === 3 && depth !== 8)) return null;
        if (!width || !height || width * height > PNG_MAX_PIXELS) return null;
      } else if (name === "PLTE") palette = data;
      else if (name === "tRNS") alpha = data;
      else if (name === "IDAT") idat.push(data);
      else if (name === "IEND") break;
      at += 12 + len;
    }
    if (!width) return null;
    const ch = PNG_CHANNELS[type]!;
    const bpp = (ch * depth) / 8;
    const stride = width * bpp;
    const raw = inflateSync(Buffer.concat(idat));
    if (raw.length < (stride + 1) * height) return null;
    const px = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)]!;
      const src = y * (stride + 1) + 1;
      const row = y * stride;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? px[row + i - bpp]! : 0;
        const b = y > 0 ? px[row + i - stride]! : 0;
        const c = i >= bpp && y > 0 ? px[row + i - stride - bpp]! : 0;
        let pred = 0;
        if (filter === 1) pred = a;
        else if (filter === 2) pred = b;
        else if (filter === 3) pred = (a + b) >> 1;
        else if (filter === 4) {
          const p = a + b - c;
          const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
          pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        } else if (filter !== 0) return null;
        px[row + i] = (raw[src + i]! + pred) & 0xff;
      }
    }
    const rgba = new Uint8Array(width * height * 4);
    const step = depth / 8; // 16-bit samples keep their high byte
    for (let p = 0; p < width * height; p++) {
      const s = (k: number) => px[(p * ch + k) * step]!;
      const o = p * 4;
      if (type === 3) {
        const i = px[p]!;
        if (!palette || i * 3 + 2 >= palette.length) return null;
        rgba.set([palette[i * 3]!, palette[i * 3 + 1]!, palette[i * 3 + 2]!, alpha && i < alpha.length ? alpha[i]! : 255], o);
      } else if (type === 0 || type === 4) rgba.set([s(0), s(0), s(0), type === 4 ? s(1) : 255], o);
      else rgba.set([s(0), s(1), s(2), type === 6 ? s(3) : 255], o);
    }
    return { width, height, rgba };
  } catch {
    return null;
  }
}

export const BLANK_WARNING =
  "the image looks empty (one uniform color): it was probably captured before the page drew. Take it again, or drop it";

/** True when `file` is a PNG this module can decode and its pixels are blank. Other formats are checked by the web UI. */
export function isBlankPng(file: string): boolean {
  const px = decodePng(readFileSync(file));
  return !!px && isBlankImage(px.rgba, px.width, px.height);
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
  if (size > MEDIA_WARN_BYTES) return { warning: `${mb(size)}: over 10 MB, consider making the file smaller` };
  return kind === "png" && isBlankPng(file) ? { warning: BLANK_WARNING } : {};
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
  else utimesSync(dest, new Date(), new Date());
  return { id };
}

export const RECENT_MS = 10 * 60 * 1000;
export const ABANDONED_MS = 24 * 60 * 60 * 1000;

export function referencedMedia(r: Pick<Review, "threads" | "rounds" | "manifests">): Set<string> {
  const ids = new Set<string>();
  for (const m of r.manifests ?? []) for (const x of m.data.media ?? []) for (const ref of [x.before, x.after]) if (ref) ids.add(ref);
  for (const t of r.threads) for (const c of t.comments) for (const id of imageRefs(c.body)) ids.add(id);
  for (const x of r.rounds) for (const id of imageRefs(x.body)) ids.add(id);
  return ids;
}

/** Deletes the review's media files nothing refers to any more: the given ones once they are 10 minutes old,
 * any other after a day (an image pasted in a comment that was never saved). Recent files are kept because
 * an unsaved comment may hold the same image. */
export function pruneMedia(mediaDir: string, keep: Set<string>, removed: Iterable<string> = [], now = Date.now()): string[] {
  let files: string[];
  try {
    files = readdirSync(mediaDir);
  } catch {
    return [];
  }
  const dropped = new Set(removed);
  const out: string[] = [];
  for (const id of files) {
    if (!MEDIA_ID.test(id) || keep.has(id)) continue;
    const file = join(mediaDir, id);
    try {
      const age = now - statSync(file).mtimeMs;
      if (age < (dropped.has(id) ? RECENT_MS : ABANDONED_MS)) continue;
      rmSync(file, { force: true });
      out.push(id);
    } catch {}
  }
  return out;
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
