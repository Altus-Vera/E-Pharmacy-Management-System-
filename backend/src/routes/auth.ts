import { Router } from "express";
import bcrypt from "bcryptjs";
import rateLimit from "express-rate-limit";
import { db } from "../db/knex.js";
import { config } from "../config.js";
import { G, isAdmin, R, requireAuth, requireRoles, signToken } from "../lib/auth.js";
import { badRequest, body, bool, forbidden, h, idParam, notFound, str, uid, passwordProblem } from "../lib/http.js";
import { E, enumIn, user as userOut } from "../lib/serialize.js";

export const authRouter = Router();
export const usersRouter = Router();

const loginLimiter = rateLimit({
  windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ detail: "Too many login attempts. Wait a minute and try again." }),
});
const HASH_ROUNDS = 11;
const cookieOpts = (secure: boolean) => ({ httpOnly: true, secure, sameSite: "strict" as const, path: "/" });

authRouter.post("/login", loginLimiter, h(async (req, res) => {
  const b = body(req);
  const username = str(b, "username") ?? "", password = str(b, "password") ?? "";
  const u = await db("users").where({ username, is_active: true }).first();
  if (!u) return res.status(401).json({ detail: "Invalid credentials" });
  if (u.locked_until && new Date(u.locked_until) > new Date()) return res.status(401).json({ detail: "Account locked. Try again later." });
  if (!(await bcrypt.compare(password, u.hashed_password))) {
    const attempts = u.failed_login_attempts + 1;
    await db("users").where({ id: u.id }).update({ failed_login_attempts: attempts, ...(attempts >= 5 ? { locked_until: new Date(Date.now() + 15 * 60_000) } : {}) });
    return res.status(401).json({ detail: "Invalid credentials" });
  }
  await db("users").where({ id: u.id }).update({ failed_login_attempts: 0, locked_until: null, last_login_at: new Date() });
  res.cookie("access_token", signToken(u), { ...cookieOpts(req.secure), maxAge: config.jwt.expiryMinutes * 60_000 });
  res.json({ user: { id: u.id, username: u.username, name: u.name, user_type: String(u.user_type).toLowerCase() } });
}));

authRouter.post("/logout", (req, res) => {
  res.clearCookie("access_token", cookieOpts(req.secure));
  res.json({ message: "Logged out" });
});

authRouter.post("/change-password", requireAuth, h(async (req, res) => {
  const b = body(req);
  const u = await db("users").where({ id: uid(req) }).first();
  if (!u) throw notFound();
  if (!(await bcrypt.compare(str(b, "current_password") ?? "", u.hashed_password))) throw badRequest("Current password is incorrect");
  const np = str(b, "new_password") ?? "";
  { const why = passwordProblem(np); if (why) throw badRequest(why); }
  await db("users").where({ id: u.id }).update({ hashed_password: await bcrypt.hash(np, HASH_ROUNDS), updated_at: new Date() });
  res.json({ message: "Password changed successfully" });
}));

// ── users (System Administrator / Pharmacy Manager) ──
usersRouter.use(requireAuth, requireRoles(G.UserAdmin));

usersRouter.get("/", h(async (_req, res) => res.json((await db("users").orderBy("name")).map(userOut))));

usersRouter.get("/:id", h(async (req, res) => {
  const u = await db("users").where({ id: idParam(req) }).first();
  if (!u) throw notFound();
  res.json(userOut(u));
}));

usersRouter.post("/", h(async (req, res) => {
  const b = body(req);
  const userType = enumIn(E.userType, str(b, "user_type"));
  if (!userType) throw badRequest("Unknown user type");
  if (userType === R.Admin && !isAdmin(req)) throw forbidden("Only a System Administrator can create administrator accounts.");
  const username = (str(b, "username") ?? "").trim(), password = str(b, "password") ?? "";
  if (!username || !password) throw badRequest("Username and password are required.");
  { const why = passwordProblem(password); if (why) throw badRequest(why); }
  if (await db("users").where({ username }).first()) throw badRequest("Username already exists");
  const nic = (str(b, "nic") ?? "").trim();
  if (nic && (await db("users").where({ nic }).first())) throw badRequest("A user with this NIC already exists");
  const now = new Date();
  const [u] = await db("users").insert({
    name: str(b, "name") ?? "", nic, user_type: userType, address: str(b, "address"), contact_number: str(b, "contact_number"),
    username, hashed_password: await bcrypt.hash(password, HASH_ROUNDS), remarks: str(b, "remarks"), is_active: true,
    created_by_user_id: uid(req), created_at: now, updated_at: now,
  }).returning("*");
  res.json(userOut(u));
}));

usersRouter.patch("/:id", h(async (req, res) => {
  const id = idParam(req), b = body(req);
  const u = await db("users").where({ id }).first();
  if (!u) throw notFound();
  // stops a manager resetting an admin's password or disabling the admin account
  if (u.user_type === R.Admin && !isAdmin(req)) throw forbidden("Only a System Administrator can change administrator accounts.");
  const upd: Record<string, unknown> = { updated_at: new Date() };
  if (str(b, "name") !== null) upd.name = str(b, "name");
  if (str(b, "contact_number") !== null) upd.contact_number = str(b, "contact_number");
  if (str(b, "address") !== null) upd.address = str(b, "address");
  if (bool(b, "is_active") !== null) upd.is_active = bool(b, "is_active");
  if (str(b, "password") !== null) { const why = passwordProblem(str(b, "password")!); if (why) throw badRequest(why); }
  if (str(b, "password") !== null) upd.hashed_password = await bcrypt.hash(str(b, "password")!, HASH_ROUNDS);
  const [out] = await db("users").where({ id }).update(upd).returning("*");
  res.json(userOut(out));
}));
