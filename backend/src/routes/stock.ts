import { Router } from "express";
import { db } from "../db/knex.js";
import { G, requireRoles } from "../lib/auth.js";
import { badRequest, body, bool, h, idParam, int, notFound, num, qInt, str, uid } from "../lib/http.js";
import { adjustment, byId, E, enumIn, movement, outlet, plain, supplierReturn, transfer } from "../lib/serialize.js";
import { consumeFifo, receive, restore, sync, take, type Drug } from "../domain/batchStock.js";

// ── outlets ──
export const outletsRouter = Router();
outletsRouter.get("/", h(async (_req, res) => res.json((await db("outlets").orderByRaw("lower(name)")).map(outlet))));
outletsRouter.post("/", requireRoles(G.Manager), h(async (req, res) => {
  const b = body(req), now = new Date();
  const name = (str(b, "name") ?? "").trim(), code = (str(b, "code") ?? "").trim();
  if (!name || !code) throw badRequest("Outlet name and code are required.");
  if (await db("outlets").where({ name }).orWhere({ code }).first()) throw badRequest("An outlet with this name or code already exists.");
  const [o] = await db("outlets").insert({ name, code, address: str(b, "address"), contact_number: str(b, "contact_number"), manager_name: str(b, "manager_name"),
    is_head_office: bool(b, "is_head_office") ?? false, is_active: true, created_at: now, updated_at: now }).returning("*");
  res.json(outlet(o));
}));
outletsRouter.patch("/:id", requireRoles(G.Manager), h(async (req, res) => {
  const id = idParam(req), b = body(req);
  if (!(await db("outlets").where({ id }).first())) throw notFound();
  const name = (str(b, "name") ?? "").trim();
  if (!name) throw badRequest("Outlet name is required.");
  if (await db("outlets").where({ name }).whereNot({ id }).first()) throw badRequest("An outlet with this name already exists.");
  const [o] = await db("outlets").where({ id }).update({ name, address: str(b, "address"), contact_number: str(b, "contact_number"), manager_name: str(b, "manager_name"),
    is_head_office: bool(b, "is_head_office") ?? false, updated_at: new Date() }).returning("*");
  res.json(outlet(o));
}));

// ── stock transfers ──
export const transfersRouter = Router();
transfersRouter.get("/", h(async (_req, res) => {
  const rows = await db("stock_transfers").orderBy("created_at", "desc");
  const outs = byId(await db("outlets")), drugs = byId(await db("drugs").whereIn("id", rows.map((r) => r.drug_id)));
  res.json(rows.map((r) => transfer(r, { from: outs.get(r.from_outlet_id), to: outs.get(r.to_outlet_id), drug: drugs.get(r.drug_id) })));
}));
transfersRouter.post("/", requireRoles(G.Stock), h(async (req, res) => {
  const b = body(req);
  const from = int(b, "from_outlet_id") ?? 0, to = int(b, "to_outlet_id") ?? 0, drugId = int(b, "drug_id") ?? 0, qty = int(b, "quantity") ?? 0;
  if (from === to) throw badRequest("Choose two different outlets.");
  if ((await db("outlets").whereIn("id", [from, to])).length !== 2) throw badRequest("Outlet not found.");
  if (!(await db("drugs").where({ id: drugId }).first())) throw badRequest("Drug not found.");
  if (qty <= 0) throw badRequest("Quantity must be above zero.");
  const now = new Date();
  const [t] = await db("stock_transfers").insert({ transfer_number: `TRF-${Date.now()}`, from_outlet_id: from, to_outlet_id: to, drug_id: drugId, quantity: qty,
    notes: str(b, "notes"), status: "Pending", requested_by_user_id: uid(req), created_at: now, updated_at: now }).returning("*");
  res.json(transfer(t));
}));
transfersRouter.patch("/:id/status", requireRoles(G.Stock), h(async (req, res) => {
  const id = idParam(req);
  const st = enumIn(E.transferStatus, str(body(req), "status"));
  if (!st) throw badRequest("Unknown status");
  const out = await db.transaction(async (tx) => {
    const t = await tx("stock_transfers").where({ id }).forUpdate().first();
    if (!t) throw notFound();
    const upd: Record<string, unknown> = { status: st, updated_at: new Date() };
    if (st === "Received" && t.status !== "Received") {
      const drug = (await tx("drugs").where({ id: t.drug_id }).forUpdate().first()) as Drug;
      await consumeFifo(tx, drug, t.quantity);
      upd.approved_by_user_id = uid(req);
    }
    const [u] = await tx("stock_transfers").where({ id }).update(upd).returning("*");
    await sync(tx, t.drug_id);
    return transfer(u, { drug: await tx("drugs").where({ id: t.drug_id }).first() });
  });
  res.json(out);
}));

// ── stock adjustments ──
export const adjustmentsRouter = Router();
adjustmentsRouter.get("/", h(async (_req, res) => {
  const rows = await db("stock_adjustments").orderBy("created_at", "desc");
  const drugs = byId(await db("drugs").whereIn("id", rows.map((r) => r.drug_id)));
  res.json(rows.map((r) => adjustment(r, { drug: drugs.get(r.drug_id) })));
}));
adjustmentsRouter.post("/", requireRoles(G.Stock), h(async (req, res) => {
  const b = body(req), userId = uid(req);
  const type = enumIn(E.adjustmentType, str(b, "adjustment_type"));
  if (!type) throw badRequest("Adjustment type must be increase or decrease.");
  const qty = int(b, "quantity") ?? 0, batchId = int(b, "drug_batch_id"), reason = (str(b, "reason") ?? "").trim();
  if (qty <= 0) throw badRequest("Quantity must be above zero.");
  if (!reason) throw badRequest("Give a reason for the adjustment.");
  const out = await db.transaction(async (tx) => {
    const drug = (await tx("drugs").where({ id: int(b, "drug_id") ?? 0 }).forUpdate().first()) as Drug | undefined;
    if (!drug) throw notFound("Drug not found");
    if (type === "Increase") {
      if (batchId !== null) await restore(tx, drug, batchId, qty);
      else await receive(tx, drug, qty, drug.unit_price, "Manual", { batchNo: drug.batch_number, expiry: drug.expiry_date });
    } else if (batchId !== null) {
      const bt = await tx("drug_batches").where({ id: batchId, drug_id: drug.id }).first();
      if (!bt) throw badRequest("Batch not found for this drug");
      await take(tx, bt, drug, qty);
    } else await consumeFifo(tx, drug, qty, true);   // write-offs take expired stock first
    const now = new Date();
    const [a] = await tx("stock_adjustments").insert({ adjustment_number: `ADJ-${Date.now()}`, drug_id: drug.id, quantity: qty, adjustment_type: type, reason,
      adjusted_by_user_id: userId, created_at: now, updated_at: now }).returning("*");
    await tx("stock_movements").insert({ drug_id: drug.id, movement_type: "Adjustment", quantity: type === "Increase" ? qty : -qty, reference_type: "Manual",
      reference_id: a.id, notes: reason, performed_by_user_id: userId, created_at: now });
    await sync(tx, drug.id);
    return adjustment(a);
  });
  res.json(out);
}));

// ── stock locations & units of measure ──
function simpleMaster(table: string, fields: (b: Record<string, unknown>) => Record<string, unknown>, nameRequired = "Name is required.") {
  const r = Router();
  r.get("/", h(async (_req, res) => res.json((await db(table).orderByRaw("lower(name)")).map(plain))));
  r.post("/", requireRoles(G.Stock), h(async (req, res) => {
    const f = fields(body(req));
    if (!String(f.name ?? "").trim()) throw badRequest(nameRequired);
    const now = new Date();
    const [row] = await db(table).insert({ ...f, is_active: true, created_at: now, updated_at: now }).returning("*");
    res.json(plain(row));
  }));
  r.patch("/:id", requireRoles(G.Stock), h(async (req, res) => {
    const id = idParam(req), b = body(req);
    if (!(await db(table).where({ id }).first())) throw notFound();
    const upd: Record<string, unknown> = { updated_at: new Date() };
    for (const [k, v] of Object.entries(fields(b))) if (v !== null && !(k === "name" && !String(v).trim())) upd[k] = v;
    if (bool(b, "is_active") !== null) upd.is_active = bool(b, "is_active");
    const [row] = await db(table).where({ id }).update(upd).returning("*");
    res.json(plain(row));
  }));
  return r;
}
export const locationsRouter = simpleMaster("stock_locations", (b) => ({ name: str(b, "name"), description: str(b, "description") }), "Location name is required.");
export const uomRouter = simpleMaster("units_of_measure", (b) => ({ name: str(b, "name"), abbreviation: str(b, "abbreviation") }), "Unit name is required.");

// ── stock ledger (read-only) ──
export const movementsRouter = Router();
movementsRouter.get("/", h(async (req, res) => {
  const q = db("stock_movements");
  const drugId = Number(req.query.drugId);
  if (req.query.drugId !== undefined && Number.isInteger(drugId)) q.where({ drug_id: drugId });
  res.json((await q.orderBy("created_at", "desc").limit(Math.min(Math.max(qInt(req.query.take, 200), 1), 1000))).map(movement));
}));

// ── supplier returns ──
export const supplierReturnsRouter = Router();
supplierReturnsRouter.get("/", h(async (_req, res) => {
  const rows = await db("supplier_returns").orderBy("created_at", "desc");
  const sups = byId(await db("suppliers").whereIn("id", rows.map((r) => r.supplier_id)));
  const drugs = byId(await db("drugs").whereIn("id", rows.map((r) => r.drug_id)));
  res.json(rows.map((r) => supplierReturn(r, { supplier: sups.get(r.supplier_id), drug: drugs.get(r.drug_id) })));
}));
/** Return goods to a supplier: reduces stock and writes a stock movement. */
supplierReturnsRouter.post("/", requireRoles(G.Stock), h(async (req, res) => {
  const b = body(req), userId = uid(req);
  const qty = int(b, "quantity") ?? 0, supplierId = int(b, "supplier_id") ?? 0, batchId = int(b, "drug_batch_id"), cost = num(b, "unit_cost") ?? 0;
  if (qty <= 0) throw badRequest("Quantity must be above zero.");
  if (cost < 0) throw badRequest("Unit cost cannot be negative.");
  const out = await db.transaction(async (tx) => {
    const drug = (await tx("drugs").where({ id: int(b, "drug_id") ?? 0 }).forUpdate().first()) as Drug | undefined;
    if (!drug) throw notFound("Drug not found");
    if (!(await tx("suppliers").where({ id: supplierId }).first())) throw notFound("Supplier not found");
    if (batchId !== null) {
      const bt = await tx("drug_batches").where({ id: batchId, drug_id: drug.id }).first();
      if (!bt) throw badRequest("Batch not found for this drug");
      await take(tx, bt, drug, qty);
    } else await consumeFifo(tx, drug, qty, true);
    const now = new Date();
    const [r] = await tx("supplier_returns").insert({ return_number: `SRN-${Date.now()}`, supplier_id: supplierId, drug_id: drug.id, quantity: qty, unit_cost: cost,
      reason: str(b, "reason"), processed_by_user_id: userId, created_at: now, updated_at: now }).returning("*");
    await tx("stock_movements").insert({ drug_id: drug.id, movement_type: "ReturnToSupplier", quantity: -qty, unit_cost: cost, reference_type: "SupplierReturn",
      reference_id: r.id, notes: str(b, "reason"), performed_by_user_id: userId, created_at: now });
    await sync(tx, drug.id);
    return supplierReturn(r);
  });
  res.json(out);
}));
