import { db } from "./knex.js";
import * as m001 from "./migrations/001_initial.js";
import * as m002 from "./migrations/002_privacy.js";
import * as m003 from "./migrations/003_ai_ledger.js";
import * as m004 from "./migrations/004_whatsapp.js";
import * as m005 from "./migrations/005_drug_manufacturer.js";
import type { Knex } from "knex";

/** Migrations are listed in code (no file scanning), so the same list runs from TypeScript and from the built JS. */
const migrations: Record<string, { up: (k: Knex) => Promise<void>; down: (k: Knex) => Promise<void> }> = {
  "001_initial": m001,
  "002_privacy": m002,
  "003_ai_ledger": m003,
  "004_whatsapp": m004,
  "005_drug_manufacturer": m005,
};

export const migrationSource: Knex.MigrationSource<string> = {
  getMigrations: async () => Object.keys(migrations),
  getMigrationName: (name) => name,
  getMigration: async (name) => migrations[name],
};

export async function migrateLatest(): Promise<string[]> {
  const [, applied] = await db.migrate.latest({ migrationSource });
  return applied as string[];
}

if (process.argv[1] && /migrate\.(ts|js)$/.test(process.argv[1])) {
  migrateLatest()
    .then((a) => { console.log(a.length ? `Applied: ${a.join(", ")}` : "Database is up to date."); return db.destroy(); })
    .catch((e) => { console.error("Migration failed:", e.message); process.exit(1); });
}
