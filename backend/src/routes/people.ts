import { Router } from "express";
import { db } from "../db/knex.js";
import { G, isManager, requireRoles } from "../lib/auth.js";
import { badRequest, body, bool, date, forbidden, h, idParam, notFound, num, str } from "../lib/http.js";
import { E, enumIn, customer as customerOut, doctor as doctorOut, plain } from "../lib/serialize.js";

const clampPct = (v: number) => Math.min(Math.max(v, 0), 100);
const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => "\\" + m)}%`;

// ── customers ──
export const customersRouter = Router();
customersRouter.get("/", h(async (req, res) => {
  const q = db("customers");
  const s = typeof req.query.search === "string" ? req.query.search : null;
  if (s !== null) q.where((w) => w.whereILike("name", like(s)).orWhereILike("contact_number", like(s)));
  res.json((await q.orderByRaw("lower(name)")).map(customerOut));
}));
customersRouter.get("/:id", h(async (req, res) => {
  const c = await db("customers").where({ id: idParam(req) }).first();
  if (!c) throw notFound();
  res.json(customerOut(c));
}));
function customerFields(b: Record<string, unknown>) {
  const g = str(b, "gender");
  const gender = g === null ? null : enumIn(E.gender, g);
  if (g !== null && !gender) throw badRequest("Gender must be male, female or other.");
  return { name: str(b, "name") ?? "", contact_number: str(b, "contact_number") ?? "", email: str(b, "email"), address: str(b, "address"),
    dob: date(b, "dob"), gender, clinical_remarks: str(b, "clinical_remarks") };
}
customersRouter.post("/", requireRoles(G.Pos), h(async (req, res) => {
  const b = body(req), now = new Date();
  const f = customerFields(b);
  if (!f.name.trim() || !f.contact_number.trim()) throw badRequest("Name and contact number are required.");
  const [c] = await db("customers").insert({ ...f, discount_rate: isManager(req) ? clampPct(num(b, "discount_rate") ?? 0) : 0,
    loyalty_points: 0, is_active: true, created_at: now, updated_at: now }).returning("*");
  res.json(customerOut(c));
}));
customersRouter.patch("/:id", requireRoles(G.Pos), h(async (req, res) => {
  const id = idParam(req), b = body(req);
  const c = await db("customers").where({ id }).first();
  if (!c) throw notFound();
  const upd: Record<string, unknown> = { ...customerFields(b), updated_at: new Date() };
  const rate = num(b, "discount_rate");
  if (rate !== null && rate !== c.discount_rate) {
    if (!isManager(req)) throw forbidden("Only a Pharmacy Manager can set customer discount rates.");
    upd.discount_rate = clampPct(rate);
  }
  if (bool(b, "is_active") !== null) upd.is_active = bool(b, "is_active");
  const [out] = await db("customers").where({ id }).update(upd).returning("*");
  res.json(customerOut(out));
}));

// ── doctors ──
export const doctorsRouter = Router();
doctorsRouter.get("/", h(async (req, res) => {
  const q = db("doctors");
  const s = typeof req.query.search === "string" ? req.query.search : null;
  if (s !== null) q.where((w) => w.whereILike("name", like(s)).orWhereILike("slmc_reg_no", like(s)).orWhereILike("contact_number", like(s)));
  res.json((await q.orderByRaw("lower(name)")).map(doctorOut));
}));
doctorsRouter.post("/", requireRoles(G.Pos), h(async (req, res) => {
  const b = body(req);
  const name = (str(b, "name") ?? "").trim(), slmc = (str(b, "slmc_reg_no") ?? "").trim();
  if (!name) throw badRequest("Doctor name is required.");
  if (!slmc) throw badRequest("SLMC Registration Number is required.");
  if (await db("doctors").where({ slmc_reg_no: slmc }).first()) throw badRequest("A doctor with this SLMC Registration Number already exists.");
  const now = new Date();
  const [d] = await db("doctors").insert({ name, slmc_reg_no: slmc, specialization: str(b, "specialization"), contact_number: str(b, "contact_number"),
    email: str(b, "email"), hospital: str(b, "hospital"), address: str(b, "address"),
    discount_rate: isManager(req) ? clampPct(num(b, "discount_rate") ?? 0) : 0, is_active: true, created_at: now, updated_at: now }).returning("*");
  res.json(doctorOut(d));
}));
doctorsRouter.patch("/:id", requireRoles(G.Pos), h(async (req, res) => {
  const id = idParam(req), b = body(req);
  const d = await db("doctors").where({ id }).first();
  if (!d) throw notFound();
  const upd: Record<string, unknown> = { updated_at: new Date() };
  for (const k of ["name", "specialization", "contact_number", "email", "hospital", "address"]) if (str(b, k) !== null) upd[k] = str(b, k);
  const slmc = str(b, "slmc_reg_no");
  if (slmc !== null) {
    if (await db("doctors").whereNot({ id }).andWhere({ slmc_reg_no: slmc }).first()) throw badRequest("Another doctor already has this SLMC Registration Number.");
    upd.slmc_reg_no = slmc.trim();
  }
  if (bool(b, "is_active") !== null) upd.is_active = bool(b, "is_active");
  const rate = num(b, "discount_rate");
  if (rate !== null && rate !== d.discount_rate) {
    if (!isManager(req)) throw forbidden("Only a Pharmacy Manager can set doctor discount rates.");
    upd.discount_rate = clampPct(rate);
  }
  const [out] = await db("doctors").where({ id }).update(upd).returning("*");
  res.json(doctorOut(out));
}));

// ── suppliers ──
export const suppliersRouter = Router();
suppliersRouter.get("/", h(async (_req, res) => res.json((await db("suppliers").orderByRaw("lower(name)")).map(plain))));
const supplierFields = (b: Record<string, unknown>) => ({ name: str(b, "name") ?? "", address: str(b, "address"), contact_number: str(b, "contact_number"), special_remarks: str(b, "special_remarks") });
suppliersRouter.post("/", requireRoles(G.Stock), h(async (req, res) => {
  const f = supplierFields(body(req));
  if (!f.name.trim()) throw badRequest("Supplier name is required.");
  const now = new Date();
  const [s] = await db("suppliers").insert({ ...f, created_at: now, updated_at: now }).returning("*");
  res.json(plain(s));
}));
suppliersRouter.patch("/:id", requireRoles(G.Stock), h(async (req, res) => {
  const id = idParam(req);
  if (!(await db("suppliers").where({ id }).first())) throw notFound();
  const [s] = await db("suppliers").where({ id }).update({ ...supplierFields(body(req)), updated_at: new Date() }).returning("*");
  res.json(plain(s));
}));

// ── drug categories ──
export const categoriesRouter = Router();
categoriesRouter.get("/", h(async (_req, res) => res.json((await db("drug_categories").orderByRaw("lower(name)")).map(plain))));
categoriesRouter.post("/", requireRoles(G.Stock), h(async (req, res) => {
  const b = body(req), now = new Date();
  const [c] = await db("drug_categories").insert({ name: str(b, "name") ?? "", description: str(b, "description"), created_at: now, updated_at: now }).returning("*");
  res.json(plain(c));
}));
categoriesRouter.patch("/:id", requireRoles(G.Stock), h(async (req, res) => {
  const id = idParam(req), b = body(req);
  if (!(await db("drug_categories").where({ id }).first())) throw notFound();
  const [c] = await db("drug_categories").where({ id }).update({ name: str(b, "name") ?? "", description: str(b, "description"), updated_at: new Date() }).returning("*");
  res.json(plain(c));
}));
