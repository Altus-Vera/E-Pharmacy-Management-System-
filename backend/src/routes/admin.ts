import { Router } from "express";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { db } from "../db/knex.js";
import { config } from "../config.js";
import { G, requireRoles } from "../lib/auth.js";
import { h, HttpError, qDate, qInt } from "../lib/http.js";
import { ensureDir, encryptBuffer } from "../lib/files.js";
import { logger } from "../lib/logger.js";

const run = promisify(execFile);

// ── audit log (managers) ──
export const auditRouter = Router();
auditRouter.use(requireRoles(G.Manager));
auditRouter.get("/", h(async (req, res) => {
  const q = db("audit_logs");
  const from = qDate(req.query.from), to = qDate(req.query.to);
  if (from) q.where("created_at", ">=", from);
  if (to) q.where("created_at", "<", new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate() + 1)));
  const userId = Number(req.query.userId);
  if (req.query.userId !== undefined && Number.isInteger(userId)) q.where({ user_id: userId });
  if (typeof req.query.entity === "string" && req.query.entity.trim()) q.where({ entity_type: req.query.entity });
  const logs = await q.orderBy("created_at", "desc").limit(Math.min(Math.max(qInt(req.query.take, 500), 1), 5000));
  const users = new Map((await db("users").select("id", "name")).map((u) => [u.id, u.name]));
  res.json(logs.map((a) => ({ id: a.id, user_id: a.user_id, user_name: a.user_id !== null ? users.get(a.user_id) ?? null : null, action: a.action,
    entity_type: a.entity_type, entity_id: a.entity_id, new_value: a.new_value, ip_address: a.ip_address, created_at: a.created_at })));
}));

// ── database backups (System Administrator) ──
export const adminRouter = Router();
adminRouter.use(requireRoles(G.AdminOnly));

/** Full PostgreSQL backup (pg_dump, custom format) into BACKUP_DIR. Read-only: never modifies data. */
adminRouter.post("/backup", h(async (_req, res) => {
  await ensureDir(config.backupDir);
  const url = new URL(config.databaseUrl);
  const dbName = url.pathname.replace(/^\//, "");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "_").slice(0, 15);
  const file = `${dbName}_${stamp}.dump`;
  const full = path.join(config.backupDir, file);
  try {
    // arguments are passed as a list (no shell), and the password goes through the environment, not the command line
    await run(config.pgDumpPath, ["--format=custom", "--no-owner", `--file=${full}`, "--host", url.hostname, "--port", url.port || "5432",
      "--username", decodeURIComponent(url.username), dbName], { env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) }, timeout: 600_000 });
  } catch (e) {
    logger.error({ err: (e as Error).message }, "Backup failed");
    await fs.rm(full, { force: true });
    throw new HttpError(500, "The backup could not be written. Check PG_DUMP_PATH and BACKUP_DIR on the server.");
  }
  // PDPA s.10: the dump contains every patient record, so it is encrypted at rest (decrypt with scripts/decrypt-file.ts)
  let encrypted = false;
  if (config.fileKey) { await fs.writeFile(full, encryptBuffer(await fs.readFile(full)), { mode: 0o600 }); encrypted = true; }
  res.json({ file, database: dbName, created_at: new Date(), encrypted, message: encrypted ? "Encrypted backup written to the server backup folder." : "Backup written to the server backup folder (NOT encrypted: set FILE_ENCRYPTION_KEY)." });
}));

adminRouter.get("/backups", h(async (_req, res) => {
  let names: string[] = [];
  try { names = (await fs.readdir(config.backupDir)).filter((n) => n.endsWith(".dump")); } catch { /* no backups yet */ }
  const rows = await Promise.all(names.map(async (n) => {
    const st = await fs.stat(path.join(config.backupDir, n));
    return { finished_at: st.mtime, device: path.join(config.backupDir, n), size_bytes: st.size };
  }));
  res.json(rows.sort((a, b) => +b.finished_at - +a.finished_at).slice(0, 50));
}));
