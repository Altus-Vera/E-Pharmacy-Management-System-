// Read-only: prints the SQL Server schema (tables, columns, types, nullability, defaults) and row counts.
import sql from "mssql";
import fs from "node:fs";
const cfg = JSON.parse(fs.readFileSync("../src/AltuVera.Pharmacy.API/appsettings.json", "utf8")).ConnectionStrings.DefaultConnection;
const kv = Object.fromEntries(cfg.split(";").filter(Boolean).map(p => { const i = p.indexOf("="); return [p.slice(0, i).trim().toLowerCase(), p.slice(i + 1)]; }));
const [server, instance] = kv.server.split("\\");
const pool = await sql.connect({ server, database: kv.database, user: kv["user id"], password: kv.password,
  port: Number(process.env.MSSQL_PORT || 0) || undefined, options: { ...(process.env.MSSQL_PORT ? {} : { instanceName: instance }), trustServerCertificate: true, encrypt: false } });
const cols = (await pool.query(`SELECT c.TABLE_NAME t, c.COLUMN_NAME c, c.DATA_TYPE d, c.CHARACTER_MAXIMUM_LENGTH l, c.NUMERIC_PRECISION p, c.NUMERIC_SCALE s, c.IS_NULLABLE n, c.COLUMN_DEFAULT df
  FROM INFORMATION_SCHEMA.COLUMNS c JOIN INFORMATION_SCHEMA.TABLES t ON t.TABLE_NAME=c.TABLE_NAME AND t.TABLE_TYPE='BASE TABLE' ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`)).recordset;
const by = {}; for (const r of cols) (by[r.t] ??= []).push(r);
for (const [t, cs] of Object.entries(by)) {
  const n = (await pool.query(`SELECT COUNT(*) n FROM [${t}]`)).recordset[0].n;
  console.log(`\n## ${t} (${n} rows)`);
  for (const c of cs) console.log(`  ${c.c} ${c.d}${c.l ? `(${c.l})` : c.d === "decimal" ? `(${c.p},${c.s})` : ""}${c.n === "NO" ? " NOT NULL" : ""}${c.df ? " DEFAULT " + c.df : ""}`);
}
const fks = (await pool.query(`SELECT fk.name, tp.name pt, cp.name pc, tr.name rt, cr.name rc, fk.delete_referential_action_desc del FROM sys.foreign_keys fk
  JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id=fk.object_id JOIN sys.tables tp ON tp.object_id=fkc.parent_object_id JOIN sys.columns cp ON cp.object_id=tp.object_id AND cp.column_id=fkc.parent_column_id
  JOIN sys.tables tr ON tr.object_id=fkc.referenced_object_id JOIN sys.columns cr ON cr.object_id=tr.object_id AND cr.column_id=fkc.referenced_column_id ORDER BY tp.name`)).recordset;
console.log("\n## FKS"); for (const f of fks) console.log(`  ${f.pt}.${f.pc} -> ${f.rt}.${f.rc} ${f.del}`);
const ix = (await pool.query(`SELECT t.name t, i.name i, i.is_unique u, STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY ic.key_ordinal) cols FROM sys.indexes i JOIN sys.tables t ON t.object_id=i.object_id
  JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id JOIN sys.columns c ON c.object_id=t.object_id AND c.column_id=ic.column_id WHERE i.is_primary_key=0 AND i.type>0 GROUP BY t.name,i.name,i.is_unique ORDER BY t.name`)).recordset;
console.log("\n## INDEXES"); for (const x of ix) console.log(`  ${x.t}(${x.cols})${x.u ? " UNIQUE" : ""}`);
await pool.close();
