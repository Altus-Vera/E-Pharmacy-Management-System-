import knexPkg, { type Knex } from "knex";
import pg from "pg";
import { config } from "../config.js";

// numeric → JS number (money/quantities are 2-decimal, well inside double precision)
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => (v === null ? null : Number(v)));
// JS Dates are written as UTC (timestamp columns hold UTC, never the server's local time)
(pg.defaults as { parseInputDatesAsUTC?: boolean }).parseInputDatesAsUTC = true;
// date → "YYYY-MM-DD" string, never shifted by time zones
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
// timestamp (without time zone) columns hold UTC
pg.types.setTypeParser(pg.types.builtins.TIMESTAMP, (v) => (v === null ? null : new Date(v.replace(" ", "T") + "Z")));

const knexFactory = (knexPkg as unknown as { default?: typeof knexPkg }).default ?? knexPkg;

export const db: Knex = knexFactory({
  client: "pg",
  connection: { connectionString: config.databaseUrl },
  pool: { min: 0, max: 10, afterCreate: (conn: pg.Client, done: (err: Error | null, conn: pg.Client) => void) => {
    conn.query("SET TIME ZONE 'UTC'", (err) => done(err, conn));
  } },
  migrations: { tableName: "knex_migrations" },
});

export type Tx = Knex | Knex.Transaction;
