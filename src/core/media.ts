import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { extOf, MEDIA_ID } from "./manifest.ts";
import type { Manifest } from "./model.ts";

/** Médias du manifeste : vérification, puis copie dans <git-common-dir>/loopreview/media/<revue>/<id>. */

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

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} Mo`;

/** Reconnaît le type d'après les premiers octets (une extension ne suffit pas à le garantir). */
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

/** Fichier lisible, du type annoncé par son extension, et pas trop gros. */
export function inspectMedia(file: string): MediaCheck {
  let size: number;
  try {
    const st = statSync(file);
    if (!st.isFile()) return { error: `${file} n'est pas un fichier` };
    size = st.size;
  } catch {
    return { error: `fichier introuvable : ${file}` };
  }
  if (size > MEDIA_MAX_BYTES) return { error: `${mb(size)} : au-delà de la limite de 100 Mo` };
  const ext = extOf(file);
  let kind: string | null;
  try {
    kind = sniff(readHead(file));
  } catch (e) {
    return { error: `illisible : ${(e as Error).message}` };
  }
  if (kind !== family(ext)) return { error: `le contenu de ${file} n'est pas un fichier ${ext}${kind ? ` (c'est un ${kind})` : ""}` };
  return size > MEDIA_WARN_BYTES ? { warning: `${mb(size)} : plus de 10 Mo, pensez à réduire le fichier` } : {};
}

/** Copie un fichier dans le dossier des médias de la revue et renvoie son identifiant. */
export function storeMedia(file: string, mediaDir: string): string {
  const hash = createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 12);
  const id = `${hash}.${extOf(file)}`;
  mkdirSync(mediaDir, { recursive: true });
  const dest = join(mediaDir, id);
  if (!existsSync(dest)) copyFileSync(file, dest);
  return id;
}

/** Un média déjà enregistré (manifeste republié tel que le contexte le donne) reste tel quel. */
export const isStoredMedia = (ref: string, mediaDir: string) => MEDIA_ID.test(ref) && existsSync(join(mediaDir, ref));

/** Remplace les chemins des médias (relatifs à `baseDir`) par leurs identifiants, en copiant les fichiers. */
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
