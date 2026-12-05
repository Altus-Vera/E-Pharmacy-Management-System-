import request from "supertest";
import { createApp } from "../src/app.js";
import { db } from "../src/db/knex.js";
import { migrateLatest } from "../src/db/migrate.js";
import { seedIfEmpty, seedPrivacyDefaults } from "../src/db/seed.js";

if (!/_test(\?|$)/.test(process.env.DATABASE_URL ?? "")) throw new Error("Tests must run against a *_test database.");

export const app = createApp();
export { db };

/** Empties the TEST database and re-creates the starting users. Refuses on any other database. */
export async function resetDb() {
  await migrateLatest();
  const { rows } = await db.raw("select current_database() as n");
  if (!String(rows[0].n).endsWith("_test")) throw new Error("refusing to reset a non-test database");
  const t = await db.raw("select tablename from pg_tables where schemaname='public' and tablename not like 'knex_%'");
  await db.raw(`truncate ${t.rows.map((r: { tablename: string }) => `"${r.tablename}"`).join(",")} restart identity cascade`);
  await seedIfEmpty();
  await seedPrivacyDefaults();
}

const sessions = new Map<string, string>();
/** Signs in once per user and reuses the session (keeps tests under the login rate limit). */
export async function login(username: string, password: string, fresh = false) {
  const k = `${username}:${password}`;
  if (!fresh && sessions.has(k)) return sessions.get(k)!;
  const r = await request(app).post("/api/auth/login").send({ username, password });
  if (r.status !== 200) throw new Error(`login ${username}: ${r.status} ${JSON.stringify(r.body)}`);
  const c = String(r.headers["set-cookie"][0]).split(";")[0];
  sessions.set(k, c);
  return c;
}
export const as = (cookie: string) => ({
  get: (u: string) => request(app).get(u).set("Cookie", cookie),
  post: (u: string, b?: object) => request(app).post(u).set("Cookie", cookie).send(b ?? {}),
  patch: (u: string, b?: object) => request(app).patch(u).set("Cookie", cookie).send(b ?? {}),
  put: (u: string, b?: object) => request(app).put(u).set("Cookie", cookie).send(b ?? {}),
  upload: (u: string) => request(app).post(u).set("Cookie", cookie),
  del: (u: string) => request(app).delete(u).set("Cookie", cookie),
});
