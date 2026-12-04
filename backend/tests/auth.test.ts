import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { app, as, db, login, resetDb } from "./helpers.js";

beforeAll(resetDb);

describe("auth", () => {
  it("login sets an httpOnly strict cookie and never returns the hash", async () => {
    const r = await request(app).post("/api/auth/login").send({ username: "admin", password: "Admin@123" });
    expect(r.status).toBe(200);
    const c = String(r.headers["set-cookie"][0]);
    expect(c).toMatch(/^access_token=/);
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=Strict/i);
    expect(JSON.stringify(r.body)).not.toMatch(/hashed_password|\$2[aby]\$/);
  });

  it("rejects a wrong password and unknown users the same way", async () => {
    const a = await request(app).post("/api/auth/login").send({ username: "manager", password: "nope" });
    const b = await request(app).post("/api/auth/login").send({ username: "ghost", password: "nope" });
    expect(a.status).toBe(401); expect(b.status).toBe(401);
  });

  it("protects the API without a token, and accepts a Bearer header", async () => {
    expect((await request(app).get("/api/drugs")).status).toBe(401);
    const r = await request(app).post("/api/auth/login").send({ username: "admin", password: "Admin@123" });
    const tok = String(r.headers["set-cookie"][0]).split(";")[0].split("=")[1];
    expect((await request(app).get("/api/drugs").set("Authorization", `Bearer ${tok}`)).status).toBe(200);
    expect((await request(app).get("/api/drugs").set("Authorization", "Bearer forged.token.x")).status).toBe(401);
  });

  it("sends security headers and no technology banner", async () => {
    const r = await request(app).get("/api/health");
    expect(r.headers["x-powered-by"]).toBeUndefined();
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["x-frame-options"]).toBe("DENY");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["strict-transport-security"]).toBeUndefined();
  });

  it("logout clears the cookie", async () => {
    const c = await login("pharmacist", "Pharm@123");
    const r = await as(c).post("/api/auth/logout");
    expect(String(r.headers["set-cookie"][0])).toMatch(/access_token=;|Expires=Thu, 01 Jan 1970/);
  });

  it("change-password checks the current one and the length", async () => {
    const c = await login("manager", "Manager@123");
    expect((await as(c).post("/api/auth/change-password", { current_password: "wrong", new_password: "Another@1" })).status).toBe(400);
    expect((await as(c).post("/api/auth/change-password", { current_password: "Manager@123", new_password: "x" })).status).toBe(400);
    expect((await as(c).post("/api/auth/change-password", { current_password: "Manager@123", new_password: "Manager@456" })).status).toBe(200);
    await login("manager", "Manager@456");
    await as(c).post("/api/auth/change-password", { current_password: "Manager@456", new_password: "Manager@123" });
  });
});

describe("users and roles", () => {
  it("lists users without password hashes", async () => {
    const r = await as(await login("admin", "Admin@123")).get("/api/users");
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(4);
    expect(r.body[0]).not.toHaveProperty("hashed_password");
    expect(r.body.find((u: { username: string }) => u.username === "admin").user_type).toBe("system_administrator");
  });

  it("a pharmacist cannot manage users or stock", async () => {
    const p = as(await login("pharmacist", "Pharm@123"));
    expect((await p.get("/api/users")).status).toBe(403);
    expect((await p.post("/api/drugs", { item_code: "X" })).status).toBe(403);
    expect((await p.get("/api/audit-logs")).status).toBe(403);
  });

  it("a manager cannot create or change an administrator", async () => {
    const m = as(await login("manager", "Manager@123"));
    const r = await m.post("/api/users", { name: "Evil", nic: "200012345678", user_type: "system_administrator", username: "evil", password: "Evil@1234", contact_number: "0770000000" });
    expect(r.status).toBe(403);
    expect((await m.patch("/api/users/1", { name: "Hacked" })).status).toBe(403);
  });

  it("an admin can create a user who can then log in", async () => {
    const a = as(await login("admin", "Admin@123"));
    const r = await a.post("/api/users", { name: "Cashier Two", nic: "199512345678", user_type: "pharmacist", username: "cashier2", password: "Cash@1234", contact_number: "0775555555", is_active: true });
    expect(r.status).toBe(200);
    expect(r.body.user_type).toBe("pharmacist");
    await login("cashier2", "Cash@1234");
  });
});
