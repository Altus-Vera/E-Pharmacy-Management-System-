/**
 * One-time copy of all data from the old SQL Server database into PostgreSQL.
 *  - Reads SQL Server only (never writes to it).
 *  - Refuses to run if the PostgreSQL tables already hold data (nothing is overwritten or deleted).
 *  - Keeps every id, then moves each id sequence past the highest id, and checks row counts match.
 *
 * Usage:  MSSQL_URL="Server=host;Port=1433;Database=epharmacy;User Id=...;Password=..." npm run import:sqlserver
 */
import sql from "mssql";
import { db } from "../src/db/knex.js";
import { migrateLatest } from "../src/db/migrate.js";

// parents before children (foreign keys)
const TABLES: [string, string][] = [
  ["users", "users"], ["drug_categories", "drug_categories"], ["suppliers", "suppliers"], ["drugs", "drugs"], ["drug_batches", "drug_batches"],
  ["frequency_codes", "frequency_codes"], ["customers", "customers"], ["doctors", "doctors"], ["prescriptions", "prescriptions"], ["Shifts", "shifts"],
  ["invoices", "invoices"], ["invoice_items", "invoice_items"], ["BillPrescriptions", "bill_prescriptions"], ["purchase_orders", "purchase_orders"],
  ["purchase_order_items", "purchase_order_items"], ["goods_receipts", "goods_receipts"], ["goods_receipt_items", "goods_receipt_items"],
  ["purchase_invoices", "purchase_invoices"], ["purchase_requisitions", "purchase_requisitions"], ["stock_movements", "stock_movements"],
  ["stock_locations", "stock_locations"], ["units_of_measure", "units_of_measure"], ["price_adjustments", "price_adjustments"],
  ["sales_returns", "sales_returns"], ["stock_adjustments", "stock_adjustments"], ["audit_logs", "audit_logs"], ["outlets", "outlets"],
  ["stock_transfers", "stock_transfers"], ["supplier_returns", "supplier_returns"],
];
const snake = (c: string) => c.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();   // ShiftId → shift_id, QueueDate → queue_date
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

function parseConn(s: string) {
  const kv = Object.fromEntries(s.split(";").filter(Boolean).map((p) => { const i = p.indexOf("="); return [p.slice(0, i).trim().toLowerCase(), p.slice(i + 1).trim()]; }));
  const [server, instance] = String(kv.server ?? "localhost").split("\\");
  return { server, port: kv.port ? Number(kv.port) : undefined, database: kv.database, user: kv["user id"], password: kv.password,
    options: { ...(kv.port ? {} : instance ? { instanceName: instance } : {}), trustServerCertificate: true, encrypt: false } };
}

async function main() {
  const conn = process.env.MSSQL_URL;
  if (!conn) throw new Error("Set MSSQL_URL to the SQL Server connection string.");
  await migrateLatest();
  for (const [, pgT] of TABLES) {
    const n = Number((await db(pgT).count<{ n: string }[]>({ n: "*" }).first())?.n ?? 0);
    if (n > 0) throw new Error(`PostgreSQL table "${pgT}" already has ${n} rows. The import only runs into an empty database — nothing was changed.`);
  }
  const ms = await sql.connect(parseConn(conn));
  // which columns are SQL "date" (kept as YYYY-MM-DD, never shifted)
  const meta = (await ms.query(`SELECT TABLE_NAME t, COLUMN_NAME c, DATA_TYPE d FROM INFORMATION_SCHEMA.COLUMNS`)).recordset as { t: string; c: string; d: string }[];
  const dateCols = new Set(meta.filter((m) => m.d === "date").map((m) => `${m.t}.${m.c}`));
  const report: string[] = [];
  await db.transaction(async (tx) => {
    for (const [msT, pgT] of TABLES) {
      const rows = (await ms.query(`SELECT * FROM [${msT}]`)).recordset as Record<string, unknown>[];
      const out = rows.map((r) => {
        const o: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(r)) {
          const key = snake(k);
          // mssql returns datetime2 as a JS Date in UTC (what the old API stored) and date columns at UTC midnight
          o[key] = v instanceof Date && dateCols.has(`${msT}.${k}`) ? ymd(v) : v;
        }
        return o;
      });
      for (let i = 0; i < out.length; i += 500) await tx(pgT).insert(out.slice(i, i + 500));
      if (out.length) await tx.raw(`SELECT setval(pg_get_serial_sequence(?, 'id'), (SELECT MAX(id) FROM ??))`, [pgT, pgT]);
      const n = Number((await tx(pgT).count<{ n: string }[]>({ n: "*" }).first())?.n ?? 0);
      if (n !== rows.length) throw new Error(`${pgT}: copied ${n} of ${rows.length} rows — rolled back.`);
      report.push(`${pgT.padEnd(24)} ${String(n).padStart(6)}`);
    }
  });
  await ms.close();
  console.log("Imported (all in one transaction):\n" + report.join("\n"));
  await db.destroy();
}

main().catch(async (e) => { console.error("Import failed:", e.message); await db.destroy(); process.exit(1); });
