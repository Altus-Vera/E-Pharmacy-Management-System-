import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import multer from "multer";
import { config } from "../config.js";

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

/* ── Encryption at rest (PDPA s.10) ──
   Patient files are stored as  "AVENC1" | 12-byte IV | 16-byte tag | AES-256-GCM ciphertext.
   Files written before encryption was switched on are still read as plain bytes. */
const MAGIC = Buffer.from("AVENC1");
export const isEncrypted = (b: Buffer) => b.length > MAGIC.length + 28 && b.subarray(0, MAGIC.length).equals(MAGIC);
export function encryptBuffer(plain: Buffer, key = config.fileKey): Buffer {
  if (!key) return plain;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
}
export function decryptBuffer(stored: Buffer, key = config.fileKey): Buffer {
  if (!isEncrypted(stored)) return stored;
  if (!key) throw new Error("This file is encrypted but FILE_ENCRYPTION_KEY is not set.");
  const iv = stored.subarray(6, 18), tag = stored.subarray(18, 34);
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(stored.subarray(34)), d.final()]);
}
/** Write a patient file (encrypted when a key is configured). */
export async function writeProtected(p: string, data: Buffer | string) {
  await fs.writeFile(p, encryptBuffer(typeof data === "string" ? Buffer.from(data, "utf8") : data), { mode: 0o640 });
}
/** Read a patient file written by writeProtected (or a legacy plain file). */
export async function readProtected(p: string): Promise<Buffer> { return decryptBuffer(await fs.readFile(p)); }
/** Overwrite then delete, so erased patient files are not trivially recoverable from the disk. */
export async function shred(p: string) {
  try { const st = await fs.stat(p); await fs.writeFile(p, crypto.randomBytes(Math.min(st.size, 50_000_000))); } catch { /* already gone */ }
  await fs.rm(p, { force: true });
}
