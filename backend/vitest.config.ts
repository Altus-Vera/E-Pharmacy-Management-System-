import { defineConfig } from "vitest/config";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Tests run against a separate database (<name>_test) — never the real one.
const dotenv = Object.fromEntries(readFileSync(".env", "utf8").split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const testDb = process.env.TEST_DATABASE_URL ?? (dotenv.DATABASE_URL ?? "").replace(/\/([^/?]+)(\?|$)/, (_m, n, q) => `/${n}_test${q}`);
const tmp = path.join(os.tmpdir(), "altusvera-test-files");

export default defineConfig({
  test: {
    env: { NODE_ENV: "test", DATABASE_URL: testDb, UPLOADS_DIR: path.join(tmp, "uploads"), PRIVATE_UPLOADS_DIR: path.join(tmp, "private"), BACKUP_DIR: path.join(tmp, "backups"),
      // test-only key (random per run) so file encryption is exercised
      FILE_ENCRYPTION_KEY: Buffer.from(Array.from({ length: 32 }, () => Math.floor(Math.random() * 256))).toString("base64"),
      // WhatsApp webhook checks (test values; no token, so nothing is ever sent to Meta from tests)
      WHATSAPP_VERIFY_TOKEN: "test-verify-token", WHATSAPP_APP_SECRET: "test-app-secret", WHATSAPP_ACCESS_TOKEN: "", WHATSAPP_PHONE_NUMBER_ID: "", WHATSAPP_TEST_MODE: "true" },
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
