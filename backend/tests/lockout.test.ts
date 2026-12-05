import { beforeAll, expect, it } from "vitest";
import request from "supertest";
import { app, db, resetDb } from "./helpers.js";

beforeAll(resetDb);

it("locks the account after 5 failures", async () => {
  for (let i = 0; i < 5; i++) await request(app).post("/api/auth/login").send({ username: "stockmgr", password: "bad" });
  const r = await request(app).post("/api/auth/login").send({ username: "stockmgr", password: "Stock@123" });
  expect(r.status).toBe(401);
  expect(r.body.detail).toMatch(/locked/i);
  await db("users").where({ username: "stockmgr" }).update({ failed_login_attempts: 0, locked_until: null });
});
