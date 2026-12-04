import { Router } from "express";
import { db } from "../db/knex.js";
import { G, requireRoles } from "../lib/auth.js";
import { badRequest, body, bool, date, h, idParam, int, notFound, num, str, todayUtc, uid } from "../lib/http.js";
import { byId, E, enumIn, goodsReceipt, groupBy, purchaseOrder } from "../lib/serialize.js";
import { receive, sync, type Drug } from "../domain/batchStock.js";

export const purchaseOrdersRouter = Router();
export const grnRouter = Router();

purchaseOrdersRouter.get("/", h(async (_req, res) => {
  const rows = await db("purchase_orders").orderBy("created_at", "desc");
  const sups = byId(await db("suppliers").whereIn("id", rows.map((r) => r.supplier_id)));
  const items = groupBy(await db("purchase_order_items").whereIn("purchase_order_id", rows.map((r) => r.id)).orderBy("id"), "purchase_order_id");
  res.json(rows.map((r) => purchaseOrder(r, { supplier: sups.get(r.supplier_id), items: items.get(r.id) ?? [] })));
}));
purchaseOrdersRouter.get("/:id", h(async (req, res) => {
  const po = await db("purchase_orders").where({ id: idParam(req) }).first();
  if (!po) throw notFound();
  const items = await db("purchase_order_items").where({ purchase_order_id: po.id }).orderBy("id");
  const drugs = byId(await db("drugs").whereIn("id", items.map((i) => i.drug_id)));
  res.json(purchaseOrder(po, { supplier: await db("suppliers").where({ id: po.supplier_id }).first(), items, itemDrugs: drugs }));
}));
purchaseOrdersRouter.post("/", requireRoles(G.Stock), h(async (req, res) => {
  const b = body(req);
  const supplierId = int(b, "supplier_id") ?? 0, orderDate = date(b, "order_date");
  const lines = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
  if (!(await db("suppliers").where({ id: supplierId }).first())) throw badRequest("Select a supplier.");
  if (!orderDate) throw badRequest("Order date is required.");
  if (!lines.length) throw badRequest("Add at least one line.");
  const out = await db.transaction(async (tx) => {
    const now = new Date();
    const [po] = await tx("purchase_orders").insert({ order_number: `PO-${Date.now()}`, supplier_id: supplierId, order_date: orderDate,
      expected_delivery_date: date(b, "expected_delivery_date"), status: "Draft", remarks: str(b, "remarks"), created_by_user_id: uid(req), created_at: now, updated_at: now }).returning("*");
    const items = [];
    for (const l of lines) {
      const drugId = int(l, "drug_id") ?? 0, qty = int(l, "quantity_ordered") ?? 0, cost = num(l, "unit_cost") ?? 0;
      if (!(await tx("drugs").where({ id: drugId }).first())) throw badRequest(`Drug ${drugId} not found`);
      if (qty <= 0) throw badRequest("Every line needs a drug and a quantity above zero.");
      if (cost < 0) throw badRequest("Unit cost cannot be negative.");
      const [it] = await tx("purchase_order_items").insert({ purchase_order_id: po.id, drug_id: drugId, quantity_ordered: qty, quantity_received: 0, unit_cost: cost }).returning("*");
      items.push(it);
    }
    return purchaseOrder(po, { items });
  });
  res.json(out);
}));
purchaseOrdersRouter.patch("/:id/status", requireRoles(G.Stock), h(async (req, res) => {
  const id = idParam(req);
  const st = enumIn(E.poStatus, str(body(req), "status"));
  if (!st) throw badRequest("Unknown status");
  if (!(await db("purchase_orders").where({ id }).first())) throw notFound();
  const [po] = await db("purchase_orders").where({ id }).update({ status: st, updated_at: new Date() }).returning("*");
  res.json(purchaseOrder(po));
}));

grnRouter.get("/", h(async (_req, res) => {
  const rows = await db("goods_receipts").orderBy("created_at", "desc");
  const sups = byId(await db("suppliers").whereIn("id", rows.map((r) => r.supplier_id)));
  const items = groupBy(await db("goods_receipt_items").whereIn("goods_receipt_id", rows.map((r) => r.id)).orderBy("id"), "goods_receipt_id");
  res.json(rows.map((r) => goodsReceipt(r, { supplier: sups.get(r.supplier_id), items: items.get(r.id) ?? [] })));
}));
grnRouter.post("/", requireRoles(G.Stock), h(async (req, res) => {
  const b = body(req), userId = uid(req);
  const lines = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
  if (!lines.length) throw badRequest("GRN has no items");
  const supplierId = int(b, "supplier_id") ?? 0, receivedDate = date(b, "received_date");
  if (!(await db("suppliers").where({ id: supplierId }).first())) throw badRequest("Select a supplier.");
  if (!receivedDate) throw badRequest("Received date is required.");
  const out = await db.transaction(async (tx) => {
    const now = new Date();
    const [grn] = await tx("goods_receipts").insert({ grn_number: `GRN-${Date.now()}`, purchase_order_id: int(b, "purchase_order_id"), supplier_id: supplierId,
      received_date: receivedDate, notes: str(b, "notes"), received_by_user_id: userId, created_at: now, updated_at: now }).returning("*");
    const items = [], drugIds: number[] = [];
    for (const l of lines) {
      const qty = int(l, "quantity_received") ?? 0, cost = num(l, "unit_cost") ?? 0, free = bool(l, "is_free_goods") ?? false;
      const batchNo = str(l, "batch_number"), expiry = date(l, "expiry_date"), sell = num(l, "selling_price"), pack = num(l, "pack_selling_price");
      if (qty <= 0) throw badRequest("Received quantity must be above zero.");
      const drug = (await tx("drugs").where({ id: int(l, "drug_id") ?? 0 }).forUpdate().first()) as Drug | undefined;
      if (!drug) throw badRequest(`Drug ${int(l, "drug_id")} not found`);
      if (sell !== null && sell < 0) throw badRequest(`Selling price for ${drug.brand_name} cannot be negative.`);
      if (cost < 0) throw badRequest(`Unit cost for ${drug.brand_name} cannot be negative.`);
      if (expiry && expiry < todayUtc()) throw badRequest(`${drug.brand_name} batch ${batchNo ?? ""} is already expired.`);
      const price = sell ?? drug.unit_price;   // new stock may carry a new selling price
      const batch = await receive(tx, drug, qty, price, "GRN", { batchNo, expiry, mfg: date(l, "manufactured_date"), unitCost: free ? 0 : cost, packPrice: (pack ?? 0) > 0 ? pack : null });
      const [it] = await tx("goods_receipt_items").insert({ goods_receipt_id: grn.id, drug_id: drug.id, quantity_received: qty, unit_cost: cost, is_free_goods: free,
        batch_number: batchNo, expiry_date: expiry, selling_price: price, pack_selling_price: pack, drug_batch_id: batch.id }).returning("*");
      await tx("drug_batches").where({ id: batch.id }).update({ goods_receipt_item_id: it.id });
      await tx("stock_movements").insert({ drug_id: drug.id, movement_type: "Purchase", quantity: qty, unit_cost: cost, reference_type: "GoodsReceipt", reference_id: grn.id,
        notes: batchNo === null ? null : `Batch ${batchNo}`, performed_by_user_id: userId, created_at: now });
      items.push(it); drugIds.push(drug.id);
    }
    await sync(tx, ...drugIds);
    return goodsReceipt(grn, { items });
  });
  res.json(out);
}));
