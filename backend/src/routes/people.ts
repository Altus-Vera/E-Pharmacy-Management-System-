import { Router } from "express";
import { db } from "../db/knex.js";
import { G, isManager, requireRoles } from "../lib/auth.js";
import { badRequest, body, bool, date, forbidden, h, idParam, notFound, num, str, uid } from "../lib/http.js";
import { getSettings, isChild, logAccess } from "../lib/privacy.js";
import { E, enumIn, customer as customerOut, doctor as doctorOut, plain } from "../lib/serialize.js";

const clampPct = (v: number) => Math.min(Math.max(v, 0), 100);
const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => "\\" + m)}%`;

// ── customers ──
export const customersRouter = Router();
customersRouter.get("/", requireRoles(G.Pos), h(async (req, res) => {
  const q = db("customers");
  const s = typeof req.query.search === "string" ? req.query.search : null;
  if (s !== null) q.where((w) => w.whereILike("name", like(s)).orWhereILike("contact_number", like(s)));
  res.json((await q.orderByRaw("lower(name)")).map(customerOut));
}));
customersRouter.get("/:id", requireRoles(G.Pos), h(async (req, res) => {
  const c = await db("customers").where({ id: idParam(req) }).first();
  if (!c) throw notFound();
  logAccess(req, "customers", c.id, `customer #${c.id}`);
  res.json(customerOut(c));
}));
function customerFields(b: Record<string, unknown>) {
  const g = str(b, "gender");
  const gender = g === null ? null : enumIn(E.gender, g);
  if (g !== null && !gender) throw badRequest("Gender must be male, female or other.");
  return { name: str(b, "name") ?? "", contact_number: str(b, "contact_number") ?? "", email: str(b, "email"), address: str(b, "address"),
    dob: date(b, "dob"), gender, clinical_remarks: str(b, "clinical_remarks"),
    guardian_name: str(b, "guardian_name"), guardian_relationship: str(b, "guardian_relationship"), guardian_contact: str(b, "guardian_contact") };
}
/** Schedule II(a): a child's (under 16) data is processed with a parent's or guardian's involvement. */
function checkChild(f: ReturnType<typeof customerFields>) {
  if (isChild(f.dob) && !(f.guardian_name ?? "").trim()) throw badRequest("This patient is under 16. Enter the parent's or guardian's name (PDPA Schedule II(a)).");
}
/** Records that the Schedule V notice was given (and marketing consent, if asked) at collection. */
async function recordCollection(customerId: number, b: Record<string, unknown>, userId: number | null) {
  const s = await getSettings(), now = new Date();
  if (bool(b, "privacy_notice_given") === true) {
    await db("customers").where({ id: customerId }).update({ privacy_notice_given_at: now, privacy_notice_version: s.notice_version });
    await db("consent_records").insert({ customer_id: customerId, purpose: "privacy_notice", granted: true, method: str(b, "consent_method") ?? "in_person", notice_version: s.notice_version, recorded_by_user_id: userId, created_at: now });
  }
  const mk = bool(b, "marketing_consent");
  if (mk !== null) {
    const cur = await db("customers").where({ id: customerId }).first();
    if (cur.marketing_consent !== mk) {
      await db("customers").where({ id: customerId }).update({ marketing_consent: mk, marketing_consent_at: now });
      await db("consent_records").insert({ customer_id: customerId, purpose: "marketing", granted: mk, method: str(b, "consent_method") ?? "in_person", notice_version: s.notice_version, recorded_by_user_id: userId, created_at: now });
    }
  }
  const row = await db("customers").where({ id: customerId }).first();
  if (isChild(row?.dob) && bool(b, "guardian_consent") === true)
    await db("consent_records").insert({ customer_id: customerId, purpose: "guardian_consent", granted: true, method: "in_person", notice_version: s.notice_version, note: row.guardian_name, recorded_by_user_id: userId, created_at: now });
}
customersRouter.post("/", requireRoles(G.Pos), h(async (req, res) => {
  const b = body(req), now = new Date();
  const f = customerFields(b);
  if (!f.name.trim() || !f.contact_number.trim()) throw badRequest("Name and contact number are required.");
  checkChild(f);
  const [c] = await db("customers").insert({ ...f, discount_rate: isManager(req) ? clampPct(num(b, "discount_rate") ?? 0) : 0,
    loyalty_points: 0, is_active: true, created_at: now, updated_at: now }).returning("*");
  await recordCollection(c.id, b, uid(req));
  res.json(customerOut(await db("customers").where({ id: c.id }).first()));
}));
customersRouter.patch("/:id", requireRoles(G.Pos), h(async (req, res) => {
  const id = idParam(req), b = body(req);
  const c = await db("customers").where({ id }).first();
  if (!c) throw notFound();
  if (c.anonymised_at) throw badRequest("This patient's data has been anonymised and can no longer be edited.");
  // only change the fields that were sent, so a partial update cannot blank the rest (s.8 accuracy)
  const all = customerFields(b);
  const fields = Object.fromEntries(Object.entries(all).filter(([k]) => k in b)) as Partial<typeof all>;
  if ("name" in fields && !String(fields.name).trim()) throw badRequest("Name is required.");
  if ("contact_number" in fields && !String(fields.contact_number).trim()) throw badRequest("Contact number is required.");
  checkChild({ ...all, dob: "dob" in fields ? all.dob : (c.dob instanceof Date ? c.dob.toISOString().slice(0, 10) : c.dob), guardian_name: "guardian_name" in fields ? all.guardian_name : c.guardian_name });
  const upd: Record<string, unknown> = { ...fields, updated_at: new Date() };
  const rate = num(b, "discount_rate");
  if (rate !== null && rate !== c.discount_rate) {
    if (!isManager(req)) throw forbidden("Only a Pharmacy Manager can set customer discount rates.");
    upd.discount_rate = clampPct(rate);
  }
  if (bool(b, "is_active") !== null) upd.is_active = bool(b, "is_active");
  await db("customers").where({ id }).update(upd);
  await recordCollection(id, b, uid(req));
  res.json(customerOut(await db("customers").where({ id }).first()));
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
