import fs from "node:fs/promises";
import path from "node:path";
import multer from "multer";

/** Real file type from the first bytes. The browser's Content-Type and file name are never trusted. */
export function sniff(b: Buffer): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 6 && (b.subarray(0, 6).toString("latin1") === "GIF87a" || b.subarray(0, 6).toString("latin1") === "GIF89a")) return "image/gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.length >= 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return null;
}
export const extFor = (type: string) => ({ "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp", "application/pdf": ".pdf" } as Record<string, string>)[type] ?? ".jpg";
export const typeForExt = (ext: string) => ({ ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" } as Record<string, string>)[ext.toLowerCase()] ?? "application/octet-stream";

/** In-memory multipart parser: files are checked by content before anything is written to disk. */
export const upload = (maxFileBytes: number, maxFiles = 4) =>
  multer({ storage: multer.memoryStorage(), limits: { fileSize: maxFileBytes, files: maxFiles, fields: 10 } });

/** Resolve `rel` inside `root`; null if it would escape the folder (path traversal). */
export function safeJoin(root: string, rel: string): string | null {
  const full = path.resolve(root, rel);
  const base = path.resolve(root) + path.sep;
  return full.startsWith(base) ? full : null;
}

export async function ensureDir(dir: string) { await fs.mkdir(dir, { recursive: true }); }
export async function exists(p: string) { try { await fs.access(p); return true; } catch { return false; } }
