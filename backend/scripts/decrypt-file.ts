// Decrypts an encrypted backup or patient file (e.g. before pg_restore).
// Usage: npx tsx scripts/decrypt-file.ts <encrypted-file> <output-file>
import fs from "node:fs/promises";
import { decryptBuffer } from "../src/lib/files.js";

const [src, out] = process.argv.slice(2);
if (!src || !out) { console.error("Usage: npx tsx scripts/decrypt-file.ts <encrypted-file> <output-file>"); process.exit(1); }
await fs.writeFile(out, decryptBuffer(await fs.readFile(src)), { mode: 0o600 });
console.log(`Decrypted to ${out}`);
