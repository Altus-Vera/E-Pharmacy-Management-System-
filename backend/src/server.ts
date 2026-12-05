import { config } from "./config.js";
import { createApp } from "./app.js";
import { db } from "./db/knex.js";
import { migrateLatest } from "./db/migrate.js";
import { seedIfEmpty, seedPrivacyDefaults } from "./db/seed.js";
import { logger } from "./lib/logger.js";
import { startRetentionJobs } from "./lib/privacy.js";

async function main() {
  const applied = await migrateLatest();
  if (applied.length) logger.info({ applied }, "Database migrated");
  await seedIfEmpty();
  await seedPrivacyDefaults();
  startRetentionJobs();
  const server = createApp().listen(config.port, () => logger.info({ port: config.port, env: config.env }, "AltusVera API listening"));
  const shutdown = (sig: string) => {
    logger.info({ sig }, "Shutting down");
    server.close(() => db.destroy().then(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((e) => { logger.fatal({ err: e }, "Startup failed"); process.exit(1); });
