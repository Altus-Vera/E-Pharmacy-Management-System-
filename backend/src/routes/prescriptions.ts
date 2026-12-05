import { Router } from "express";
import path from "node:path";
import { db } from "../db/knex.js";
import { config } from "../config.js";
import { G, requireRoles } from "../lib/auth.js";
import { badRequest, body, bool, date, h, idParam, int, notFound, num, qBool, str } from "../lib/http.js";
import { byId, customer as customerOut, doctor as doctorOut, E, enumIn, plain, prescription } from "../lib/serialize.js";
import { ensureDir, extFor, sniff, upload, writeProtected } from "../lib/files.js";
import { logAccess } from "../lib/privacy.js";
import { calculate, type FrequencyCode } from "../domain/dispensing.js";
import type { Drug } from "../domain/batchStock.js";

export const prescriptionsRouter = Router();

prescriptionsRouter.get("/", requireRoles(G.Pos), h(async (req, res) => {
  const q = db("prescriptions");
  const cid = Number(req.query.customerId);
  if (req.query.customerId !== undefined && Number.isInteger(cid)) q.where({ customer_id: cid });
  const rows = await q.orderBy("created_at", "desc");
  const cs = byId(await db("customers").whereIn("id", rows.map((r) => r.customer_id)));
  const ds = byId(await db("doctors").whereIn("id", rows.map((r) => r.doctor_id).filter(Boolean)));
  res.json(rows.map((r) => prescription(r, { customer: cs.get(r.customer_id), doctor: ds.get(r.doctor_id) })));
}));
prescriptionsRouter.get("/:id", requireRoles(G.Pos), h(async (req, res) => {
  const p = await db("prescriptions").where({ id: idParam(req) }).first();
  if (!p) throw notFound();
  logAccess(req, "prescriptions", p.id, `prescription #${p.id}`);
  res.json(prescription(p, { customer: await db("customers").where({ id: p.customer_id }).first(), doctor: p.doctor_id ? await db("doctors").where({ id: p.doctor_id }).first() : null }));
}));
prescriptionsRouter.post("/", requireRoles(G.Pos), h(async (req, res) => {
  const b = body(req);
  const reproduce = enumIn(E.reproduce, str(b, "reproduce_type"));
  if (!reproduce) throw badRequest("Reproduce type must be one time or recurrent.");
  const customerId = int(b, "customer_id") ?? 0, doctorId = int(b, "doctor_id"), issue = date(b, "issue_date");
  if (!(await db("customers").where({ id: customerId }).first())) throw badRequest("Choose the patient.");
  if (doctorId !== null && !(await db("doctors").where({ id: doctorId }).first())) throw badRequest("Doctor not found.");
  if (!issue) throw badRequest("Issue date is required.");
  const vd = int(b, "valid_days"), vm = int(b, "valid_months");
  if ((vd ?? 0) < 0 || (vm ?? 0) < 0) throw badRequest("Validity cannot be negative.");
  const now = new Date();
  const [p] = await db("prescriptions").insert({ customer_id: customerId, doctor_id: doctorId, issue_date: issue, drug_details_text: str(b, "drug_details_text"),
    reproduce_type: reproduce, valid_days: vd, valid_months: vm, is_active: true, created_at: now, updated_at: now }).returning("*");
  res.json(prescription(p));
}));
prescriptionsRouter.patch("/:id", requireRoles(G.Pos), h(async (req, res) => {
  const id = idParam(req), b = body(req);
  if (!(await db("prescriptions").where({ id }).first())) throw notFound();
  const upd: Record<string, unknown> = { updated_at: new Date() };
  if (bool(b, "is_active") !== null) upd.is_active = bool(b, "is_active");
  const [p] = await db("prescriptions").where({ id }).update(upd).returning("*");
  res.json(prescription(p));
}));
prescriptionsRouter.post("/:id/scan", requireRoles(G.Pos), upload(10_000_000, 1).single("file"), h(async (req, res) => {
  const id = idParam(req);
  const p = await db("prescriptions").where({ id }).first();
  if (!p) throw notFound();
  if (!req.file) throw badRequest("Attach the scanned copy of the prescription.");
  const type = sniff(req.file.buffer);
  if (!type || type === "image/gif") throw badRequest("Use a JPG, PNG or WebP photo, or a PDF.");
  const dir = path.join(config.uploadsDir, "prescriptions");
  await ensureDir(dir);
  const name = `rx_${id}_${Math.floor(Date.now() / 1000)}${extFor(type)}`;
  await writeProtected(path.join(dir, name), req.file.buffer);
  const [u] = await db("prescriptions").where({ id }).update({ scan_file_path: `prescriptions/${name}`, updated_at: new Date() }).returning("*");
  res.json(prescription(u));
}));

// ── dose codes ──
export const frequencyRouter = Router();
frequencyRouter.get("/", h(async (req, res) => {
  const q = db("frequency_codes");
  if (!qBool(req.query.all)) q.where({ is_active: true });
  res.json((await q.orderBy([{ column: "sort_order" }, { column: "code" }])).map(plain));
}));
function freqInvalid(b: Record<string, unknown>): string | null {
  if (!(str(b, "code") ?? "").trim() || !(str(b, "description") ?? "").trim()) return "Code and description are required.";
  const t = num(b, "times_per_day");
  if (t !== null && (t < 0 || t > 24)) return "Times per day must be between 0 and 24 (leave empty for 'as needed').";
  return null;
}
frequencyRouter.post("/", requireRoles(G.Manager), h(async (req, res) => {
  const b = body(req);
  const err = freqInvalid(b); if (err) throw badRequest(err);
  const code = str(b, "code")!.trim().toUpperCase();
  if (await db("frequency_codes").where({ code }).first()) throw badRequest(`Code ${code} already exists`);
  const now = new Date();
  const [f] = await db("frequency_codes").insert({ code, description: str(b, "description")!.trim(), times_per_day: num(b, "times_per_day"),
    sort_order: int(b, "sort_order") ?? 100, is_active: bool(b, "is_active") ?? true, created_at: now, updated_at: now }).returning("*");
  res.json(plain(f));
}));
frequencyRouter.patch("/:id", requireRoles(G.Manager), h(async (req, res) => {
  const id = idParam(req), b = body(req);
  if (!(await db("frequency_codes").where({ id }).first())) throw notFound();
  const err = freqInvalid(b); if (err) throw badRequest(err);
  const upd: Record<string, unknown> = { description: str(b, "description")!.trim(), times_per_day: num(b, "times_per_day"), updated_at: new Date() };
  if (int(b, "sort_order") !== null) upd.sort_order = int(b, "sort_order");
  if (bool(b, "is_active") !== null) upd.is_active = bool(b, "is_active");
  const [f] = await db("frequency_codes").where({ id }).update(upd).returning("*");
  res.json(plain(f));
}));

// ── "how much for N days" ──
export const dispenseRouter = Router();
dispenseRouter.post("/calculate", h(async (req, res) => {
  const b = body(req);
  const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
  if (!items.length) throw badRequest("No items");
  const freqs = new Map<string, FrequencyCode>((await db("frequency_codes")).map((f) => [f.code, f]));
  const results = [], errors = [];
  for (const it of items) {
    const drug = (await db("drugs").where({ id: int(it, "drug_id") ?? 0 }).first()) as Drug | undefined;
    if (!drug) { errors.push({ drug_id: int(it, "drug_id"), detail: "Drug not found" }); continue; }
    const days = int(it, "days") ?? int(b, "days") ?? 0;
    const dose = num(it, "dose") ?? drug.default_dose ?? 1;
    const code = (str(it, "frequency_code") ?? drug.default_frequency ?? "TDS").toUpperCase();
    const fail = (detail: string) => errors.push({ drug_id: drug.id, drug: drug.brand_name, detail });
    if (days < 1 || days > 365) { fail("Days must be 1–365"); continue; }
    if (dose <= 0) { fail("Dose must be above zero"); continue; }
    const f = freqs.get(code);
    if (!f) { fail(`Unknown frequency ${code}`); continue; }
    if (drug.dose_unit != null && !((drug.content_per_unit ?? 0) > 0)) { fail(`Set how many ${drug.dose_unit} are in one ${drug.base_unit} (ERP drug record) to calculate days`); continue; }
    if (!f.times_per_day) { fail(`${f.code} is 'as needed' — enter the quantity by hand`); continue; }
    results.push(await calculate(db, drug, dose, f, days));
  }
  res.json({ items: results, errors, total: Math.round(results.reduce((s, r) => s + r.total, 0) * 100) / 100 });
}));

export { customerOut, doctorOut };
