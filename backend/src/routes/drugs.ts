import { Router } from "express";
import { db, type Tx } from "../db/knex.js";
import { G, isManager, requireRoles } from "../lib/auth.js";
import { addDays, badRequest, body, bool, date, forbidden, h, idParam, int, notFound, num, qBool, str, todayUtc, uid, ymd } from "../lib/http.js";
import { byId, drug as drugOut, E, enumIn, groupBy, plain, priceAdjustment } from "../lib/serialize.js";
import { consumeFifo, isSellable, receive, restore, StockError, sync, type Batch, type Drug } from "../domain/batchStock.js";
import { SellModes } from "../domain/dispensing.js";

export const drugsRouter = Router();
export const drugBatchesRouter = Router();

const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => "\\" + m)}%`;

/** Drugs with category, supplier and their sellable batches (oldest first), shaped like before. */
export async function loadDrugs(tx: Tx, rows: Drug[]) {
  if (!rows.length) return [];
  const ids = rows.map((d) => d.id);
  const [cats, sups, batches] = await Promise.all([
    tx("drug_categories").whereIn("id", rows.map((d) => d.category_id).filter(Boolean)),
    tx("suppliers").whereIn("id", rows.map((d) => d.supplier_id).filter(Boolean)),
    tx("drug_batches").whereIn("drug_id", ids).andWhere("quantity_remaining", ">", 0)
      .andWhere((w) => w.whereNull("expiry_date").orWhere("expiry_date", ">=", todayUtc())).orderBy([{ column: "received_at" }, { column: "id" }]),
  ]);
  const c = byId(cats), s = byId(sups), b = groupBy(batches, "drug_id");
  return rows.map((d) => drugOut(d, { category: c.get(d.category_id) ?? null, supplier: s.get(d.supplier_id) ?? null, batches: b.get(d.id) ?? [] }));
}

drugsRouter.get("/", h(async (req, res) => {
  const q = db("drugs");
  const s = typeof req.query.search === "string" ? req.query.search : null;
  if (s !== null) q.where((w) => w.whereILike("brand_name", like(s)).orWhereILike("generic_name", like(s)).orWhereILike("item_code", like(s)).orWhereILike("manufacturer", like(s)));
  // "low stock" = at or below the reorder level (the threshold is the lower, critical level)
  if (qBool(req.query.lowStock)) q.where("is_active", true).andWhere((w) => w.whereRaw("quantity <= reorder_level").orWhereRaw("quantity <= low_stock_threshold"));
  if (qBool(req.query.expiringSoon)) q.whereNotNull("expiry_date").andWhere("expiry_date", "<=", ymd(addDays(new Date(), 90)));
  res.json(await loadDrugs(db, await q.orderByRaw("lower(brand_name)")));
}));

drugsRouter.get("/:id", h(async (req, res) => {
  const d = await db("drugs").where({ id: idParam(req) }).first();
  if (!d) throw notFound();
  res.json((await loadDrugs(db, [d]))[0]);
}));

type DrugReq = ReturnType<typeof readDrug>;
function readDrug(b: Record<string, unknown>) {
  const form = enumIn(E.dosageForm, str(b, "dosage_form"));
  if (!form) throw badRequest("Dosage form must be syrup, tablet, capsule, vial or other.");
  const r = {
    item_code: (str(b, "item_code") ?? "").trim(), brand_name: (str(b, "brand_name") ?? "").trim(), generic_name: (str(b, "generic_name") ?? "").trim(),
    active_ingredient: str(b, "active_ingredient"), manufacturer: str(b, "manufacturer"), description: str(b, "description"), strength: str(b, "strength"), dosage_form: form,
    storage_requirements: str(b, "storage_requirements"), batch_number: str(b, "batch_number"), manufactured_date: date(b, "manufactured_date"),
    expiry_date: date(b, "expiry_date"), unit_price: num(b, "unit_price") ?? 0, discount: num(b, "discount") ?? 0, quantity: int(b, "quantity") ?? 0,
    pack_size: int(b, "pack_size"), low_stock_threshold: int(b, "low_stock_threshold") ?? 0, reorder_level: int(b, "reorder_level") ?? 0,
    is_prescription_only: bool(b, "is_prescription_only") ?? false, is_otc: bool(b, "is_otc") ?? false, is_high_alert: bool(b, "is_high_alert") ?? false,
    is_narcotic: bool(b, "is_narcotic") ?? false, is_active: bool(b, "is_active") ?? false, category_id: int(b, "category_id"), supplier_id: int(b, "supplier_id"),
    price_change_reason: str(b, "price_change_reason"), base_unit: str(b, "base_unit"), sell_mode: str(b, "sell_mode"), units_per_strip: int(b, "units_per_strip"),
    non_loose_reason: str(b, "non_loose_reason"), min_loose_qty: int(b, "min_loose_qty"), dose_unit: str(b, "dose_unit"), content_per_unit: num(b, "content_per_unit"),
    default_dose: num(b, "default_dose"), default_frequency: str(b, "default_frequency"), max_days: int(b, "max_days"), min_days: int(b, "min_days"),
  };
  if (!r.item_code || !r.brand_name || !r.generic_name) throw badRequest("Item code, brand name and generic name are required.");
  if (r.unit_price < 0) throw badRequest("Unit price cannot be negative.");
  if (r.quantity < 0) throw badRequest("Quantity cannot be negative.");
  return r;
}
function stockLevelError(r: DrugReq): string | null {
  if (r.reorder_level < 0 || r.low_stock_threshold < 0) return "Reorder level and low stock threshold cannot be negative.";
  if (r.sell_mode !== null && !(SellModes as readonly string[]).includes(r.sell_mode)) return "Selling rule must be loose, strip or pack.";
  if (r.sell_mode === "strip" && (r.units_per_strip ?? 0) < 1) return "Set the number of units per strip for a strip-only drug.";
  if ((r.units_per_strip ?? 0) > 0 && (r.pack_size ?? 0) > 0 && r.pack_size! % r.units_per_strip! !== 0)
    return `Pack size (${r.pack_size}) should be a whole number of strips of ${r.units_per_strip}.`;
  if (r.reorder_level < r.low_stock_threshold)
    return `Reorder level (${r.reorder_level}) must be at least the low stock threshold (${r.low_stock_threshold}). Reorder first, critical later.`;
  return null;
}
const blankToNull = (s: string | null) => (s === null ? undefined : s.trim() ? s.trim() : null);
const posOrNull = (n: number | null) => (n === null ? undefined : n > 0 ? n : null);
/** Columns written from the drug form (optional dosing fields only change when sent). */
function drugColumns(r: DrugReq) {
  const cols: Record<string, unknown> = {
    item_code: r.item_code, brand_name: r.brand_name, generic_name: r.generic_name, active_ingredient: r.active_ingredient, description: r.description,
    strength: r.strength, dosage_form: r.dosage_form, storage_requirements: r.storage_requirements, batch_number: r.batch_number,
    manufactured_date: r.manufactured_date, expiry_date: r.expiry_date, unit_price: r.unit_price, discount: r.discount,
    pack_size: (r.pack_size ?? 0) > 0 ? r.pack_size : null, low_stock_threshold: r.low_stock_threshold, reorder_level: r.reorder_level,
    is_prescription_only: r.is_prescription_only, is_otc: r.is_otc, is_high_alert: r.is_high_alert, is_narcotic: r.is_narcotic, is_active: r.is_active,
    category_id: r.category_id, supplier_id: r.supplier_id, updated_at: new Date(),
  };
  if (r.base_unit !== null) cols.base_unit = r.base_unit.trim() ? r.base_unit.trim().toLowerCase() : "unit";
  if (r.sell_mode !== null) cols.sell_mode = r.sell_mode;
  // optional: only changes when sent, so other screens that save a drug cannot blank it
  const opt: Record<string, unknown> = { manufacturer: blankToNull(r.manufacturer), units_per_strip: posOrNull(r.units_per_strip), non_loose_reason: blankToNull(r.non_loose_reason), min_loose_qty: posOrNull(r.min_loose_qty),
    dose_unit: blankToNull(r.dose_unit), content_per_unit: posOrNull(r.content_per_unit), default_dose: posOrNull(r.default_dose),
    default_frequency: blankToNull(r.default_frequency), max_days: posOrNull(r.max_days), min_days: posOrNull(r.min_days) };
  for (const [k, v] of Object.entries(opt)) if (v !== undefined) cols[k] = v;
  return cols;
}
async function checkRefs(tx: Tx, r: DrugReq) {
  if (r.category_id !== null && !(await tx("drug_categories").where({ id: r.category_id }).first())) throw badRequest("Category not found.");
  if (r.supplier_id !== null && !(await tx("suppliers").where({ id: r.supplier_id }).first())) throw badRequest("Supplier not found.");
}

drugsRouter.post("/", requireRoles(G.Stock), h(async (req, res) => {
  const r = readDrug(body(req));
  const err = stockLevelError(r); if (err) throw badRequest(err);
  const out = await db.transaction(async (tx) => {
    if (await tx("drugs").where({ item_code: r.item_code }).first()) throw badRequest("Item code already exists");
    await checkRefs(tx, r);
    const now = new Date();
    const [d] = await tx("drugs").insert({ ...drugColumns(r), quantity: 0, created_at: now }).returning("*");
    if (r.quantity > 0) await receive(tx, d, r.quantity, r.unit_price, "Opening", { batchNo: r.batch_number, expiry: r.expiry_date, mfg: r.manufactured_date });
    await sync(tx, d.id);
    return tx("drugs").where({ id: d.id }).first();
  });
  res.json(drugOut(out));
}));

drugsRouter.patch("/:id", requireRoles(G.Stock), h(async (req, res) => {
  const id = idParam(req);
  const r = readDrug(body(req));
  const err = stockLevelError(r); if (err) throw badRequest(err);
  const out = await db.transaction(async (tx) => {
    const d = (await tx("drugs").where({ id }).forUpdate().first()) as Drug | undefined;
    if (!d) throw notFound();
    if (r.item_code !== d.item_code && (await tx("drugs").where({ item_code: r.item_code }).whereNot({ id }).first())) throw badRequest("Item code already exists");
    await checkRefs(tx, r);
    const priceChanged = d.unit_price !== r.unit_price || d.discount !== r.discount;
    if (priceChanged && !isManager(req)) throw forbidden("Only a Pharmacy Manager can change price or discount.");
    if (d.unit_price !== r.unit_price)
      await tx("price_adjustments").insert({ drug_id: id, old_price: d.unit_price, new_price: r.unit_price,
        reason: r.price_change_reason?.trim() ? r.price_change_reason : "Price updated", adjusted_by_user_id: uid(req), created_at: new Date() });
    await tx("drugs").where({ id }).update(drugColumns(r));   // stock only changes through batches (quantity is not written)
    const inStock = (await tx("drug_batches").where({ drug_id: id }).andWhere("quantity_remaining", ">", 0)
      .orderBy([{ column: "received_at" }, { column: "id" }]).forUpdate()) as Batch[];
    // a price revision applies to all stock still on hand
    if (priceChanged) await tx("drug_batches").whereIn("id", inStock.map((b) => b.id)).update({ selling_price: r.unit_price, updated_at: new Date() });
    // batch no / expiry edits on the drug form correct the batch currently on sale
    const current = inStock.find((b) => isSellable(b)) ?? inStock[0];
    if (current && (r.batch_number !== d.batch_number || r.expiry_date !== d.expiry_date))
      await tx("drug_batches").where({ id: current.id }).update({ batch_number: r.batch_number, expiry_date: r.expiry_date, manufactured_date: r.manufactured_date });
    const delta = r.quantity - d.quantity;
    const fresh = { ...d, ...drugColumns(r), quantity: d.quantity } as Drug;
    if (delta > 0) {
      if (current) await restore(tx, fresh, current.id, delta);
      else await receive(tx, fresh, delta, r.unit_price, "Manual", { batchNo: r.batch_number, expiry: r.expiry_date, mfg: r.manufactured_date });
    } else if (delta < 0) await consumeFifo(tx, fresh, -delta, true);
    if (delta !== 0)
      await tx("stock_movements").insert({ drug_id: id, movement_type: "Adjustment", quantity: delta, reference_type: "Manual", notes: "Quantity edited on drug record", performed_by_user_id: uid(req), created_at: new Date() });
    await sync(tx, id);
    return tx("drugs").where({ id }).first();
  });
  res.json(drugOut(out));
}));

/** All batches of a drug, oldest first (FIFO order), with what is left in each. */
drugsRouter.get("/:id/batches", h(async (req, res) => {
  const q = db("drug_batches").where({ drug_id: idParam(req) });
  if (!qBool(req.query.includeEmpty)) q.andWhere("quantity_remaining", ">", 0);
  const today = todayUtc();
  const list = await q.orderBy([{ column: "received_at" }, { column: "id" }]);
  res.json(list.map((b) => ({ id: b.id, drug_id: b.drug_id, batch_number: b.batch_number, manufactured_date: b.manufactured_date, expiry_date: b.expiry_date,
    quantity_received: b.quantity_received, quantity_remaining: b.quantity_remaining, unit_cost: b.unit_cost, selling_price: b.selling_price,
    pack_selling_price: b.pack_selling_price, received_at: b.received_at, source: b.source, is_expired: b.expiry_date !== null && b.expiry_date < today })));
}));

drugsRouter.get("/:id/price-history", h(async (req, res) =>
  res.json((await db("price_adjustments").where({ drug_id: idParam(req) }).orderBy("created_at", "desc")).map(priceAdjustment))));

/** Edit one batch: selling price / pack price (manager only), batch number, expiry. */
drugBatchesRouter.patch("/:batchId", requireRoles(G.Stock), h(async (req, res) => {
  const batchId = idParam(req, "batchId"), b = body(req);
  const out = await db.transaction(async (tx) => {
    const bt = (await tx("drug_batches").where({ id: batchId }).forUpdate().first()) as Batch | undefined;
    if (!bt) throw notFound();
    const upd: Record<string, unknown> = { updated_at: new Date() };
    const price = num(b, "selling_price");
    if (price !== null && price !== bt.selling_price) {
      if (!isManager(req)) throw forbidden("Only a Pharmacy Manager can change a selling price.");
      if (price < 0) throw badRequest("Selling price cannot be negative.");
      const reason = str(b, "reason");
      await tx("price_adjustments").insert({ drug_id: bt.drug_id, old_price: bt.selling_price, new_price: price,
        reason: `Batch ${bt.batch_number ?? bt.id}: ${reason?.trim() ? reason : "price updated"}`, adjusted_by_user_id: uid(req), created_at: new Date() });
      upd.selling_price = price;
    }
    if (str(b, "batch_number") !== null) upd.batch_number = str(b, "batch_number");
    if (date(b, "expiry_date") !== null) upd.expiry_date = date(b, "expiry_date");
    const pack = num(b, "pack_selling_price");
    if (pack !== null && pack !== bt.pack_selling_price) {
      if (!isManager(req)) throw forbidden("Only a Pharmacy Manager can change a selling price.");
      upd.pack_selling_price = pack > 0 ? pack : null;   // 0 clears it (pack = units × unit price)
    }
    const [nb] = await tx("drug_batches").where({ id: batchId }).update(upd).returning("*");
    await sync(tx, bt.drug_id);
    return nb;
  });
  res.json(plain(out));
}));

export { StockError };
