import { beforeAll, expect, it } from "vitest";
import request from "supertest";
import { app, resetDb } from "./helpers.js";

beforeAll(resetDb);

it("limits login attempts per IP to 10 a minute", async () => {
  const codes: number[] = [];
  for (let i = 0; i < 11; i++) codes.push((await request(app).post("/api/auth/login").send({ username: "ghost", password: "x" })).status);
  expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
  expect(codes[10]).toBe(429);
});
