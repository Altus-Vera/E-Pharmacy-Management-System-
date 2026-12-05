// One-time: encrypts patient files written before FILE_ENCRYPTION_KEY was set (PDPA s.10).
// Safe to run more than once: already-encrypted files are skipped. Each file is written to a temporary
// copy, verified by decrypting it, and only then swapped in, so a failure never loses a file.
// Usage: npx tsx scripts/encrypt-existing-files.ts
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../src/config.js";
import { decryptBuffer, encryptBuffer, isEncrypted } from "../src/lib/files.js";

if (!config.fileKey) { console.error("Set FILE_ENCRYPTION_KEY in .env first."); process.exit(1); }
const roots = [path.join(config.uploadsDir, "prescriptions"), path.join(config.uploadsDir, "rx-ocr"), path.join(config.uploadsDir, "grn-ocr"), path.join(config.privateUploadsDir, "bill-rx")];
let done = 0, skipped = 0;
for (const dir of roots) {
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    const p = path.join(dir, name);
    if (!(await fs.stat(p)).isFile()) continue;
    const plain = await fs.readFile(p);
    if (isEncrypted(plain)) { skipped++; continue; }
    const enc = encryptBuffer(plain);
    if (!decryptBuffer(enc).equals(plain)) throw new Error(`Verification failed for ${p}`);
    await fs.writeFile(p + ".enc-tmp", enc, { mode: 0o640 });
    await fs.rename(p + ".enc-tmp", p);
    done++;
  }
}
console.log(`Encrypted ${done} file(s); ${skipped} already encrypted.`);
