import { Router } from "express";
import { db } from "../db/knex.js";
import { G, requireRoles } from "../lib/auth.js";
import { badRequest, body, date, h, idParam, int, notFound, num, str, uid } from "../lib/http.js";
import { byId, drug as drugOut, E, enumIn, plain, purchaseInvoice, requisition, salesReturn } from "../lib/serialize.js";
import { restore, sync, type Drug } from "../domain/batchStock.js";
import { openFor } from "../domain/shiftTotals.js";

// ── sales returns ──
export const salesReturnsRouter = Router();
salesReturnsRouter.get("/", requireRoles(G.Pos), h(async (_req, res) => {
  const rows = await db("sales_returns").orderBy("created_at", "desc");
  const inv = byId(await db("invoices").whereIn("id", rows.map((r) => r.invoice_id)));
  const drugs = byId(await db("drugs").whereIn("id", rows.map((r) => r.drug_id)));
  res.json(rows.map((r) => salesReturn(r, { invoice: inv.get(r.invoice_id), drug: drugs.get(r.drug_id) })));
}));
salesReturnsRouter.post("/", requireRoles(G.Pos), h(async (req, res) => {
  const b = body(req), userId = uid(req)!;
  const reason = enumIn(E.returnReason, str(b, "reason"));
  if (!reason) throw badRequest("Reason must be damaged, expired, wrong item, patient refusal or other.");
  const invoiceId = int(b, "invoice_id") ?? 0, drugId = int(b, "drug_id") ?? 0, qty = int(b, "quantity") ?? 0, refund = num(b, "refund_amount") ?? 0;
  if (qty <= 0) throw badRequest("Quantity must be above zero.");
  if (refund < 0) throw badRequest("Refund amount cannot be negative.");
  if (!(await db("invoices").where({ id: invoiceId }).first())) throw badRequest("Invoice not found.");
  if (!(await db("invoice_items").where({ invoice_id: invoiceId, drug_id: drugId }).first())) throw badRequest("That item is not on this invoice.");
  const shift = await openFor(db, userId);
  const now = new Date();
  const [r] = await db("sales_returns").insert({ return_number: `RET-${Date.now()}`, invoice_id: invoiceId, drug_id: drugId, quantity: qty, refund_amount: refund,
    reason, status: "Pending", notes: str(b, "notes"), processed_by_user_id: userId, shift_id: shift?.id ?? null, created_at: now, updated_at: now }).returning("*");
  res.json(salesReturn(r));
}));
salesReturnsRouter.patch("/:id/approve", requireRoles(G.Manager), h(async (req, res) => {
  const id = idParam(req);
  const out = await db.transaction(async (tx) => {
    const r = await tx("sales_returns").where({ id }).forUpdate().first();
    if (!r) throw notFound();
    if (r.status === "Approved") throw badRequest("Return already approved");
    const drug = (await tx("drugs").where({ id: r.drug_id }).forUpdate().first()) as Drug;
    const soldFrom = (await tx("invoice_items").where({ invoice_id: r.invoice_id, drug_id: r.drug_id }).whereNotNull("drug_batch_id").first())?.drug_batch_id ?? null;
    await restore(tx, drug, soldFrom, r.quantity);
    const [u] = await tx("sales_returns").where({ id }).update({ status: "Approved", updated_at: new Date() }).returning("*");
    await sync(tx, r.drug_id);
    return salesReturn(u, { drug: await tx("drugs").where({ id: r.drug_id }).first() });
  });
  res.json(out);
}));

// ── purchase requisitions ──
export const requisitionsRouter = Router();
requisitionsRouter.get("/", h(async (_req, res) => {
  const rows = await db("purchase_requisitions").orderBy("created_at", "desc");
  const drugs = byId(await db("drugs").whereIn("id", rows.map((r) => r.drug_id)));
  res.json(rows.map((r) => requisition(r, { drug: drugs.get(r.drug_id) })));
}));
requisitionsRouter.post("/", requireRoles(G.Stock), h(async (req, res) => {
  const b = body(req);
  const drugId = int(b, "drug_id") ?? 0, qty = int(b, "quantity_requested") ?? 0;
  if (!(await db("drugs").where({ id: drugId }).first())) throw badRequest("Drug not found.");
  if (qty <= 0) throw badRequest("Quantity must be above zero.");
  const now = new Date();
  const [r] = await db("purchase_requisitions").insert({ requisition_number: `REQ-${Date.now()}${Math.floor(Math.random() * 10)}`, drug_id: drugId, quantity_requested: qty,
    notes: str(b, "notes"), status: "pending", requested_by_user_id: uid(req), created_at: now, updated_at: now }).returning("*");
  res.json(requisition(r));
}));
requisitionsRouter.patch("/:id/approve", requireRoles(G.Manager), h(async (req, res) => {
  const id = idParam(req);
  if (!(await db("purchase_requisitions").where({ id }).first())) throw notFound();
  const now = new Date();
  const [r] = await db("purchase_requisitions").where({ id }).update({ status: "approved", approved_by_user_id: uid(req), approved_at: now, updated_at: now }).returning("*");
  res.json(requisition(r));
}));

// ── purchase invoices ──
export const purchaseInvoicesRouter = Router();
purchaseInvoicesRouter.get("/", h(async (_req, res) => {
  const rows = await db("purchase_invoices").orderBy("created_at", "desc");
  const sups = byId(await db("suppliers").whereIn("id", rows.map((r) => r.supplier_id)));
  res.json(rows.map((r) => purchaseInvoice(r, { supplier: sups.get(r.supplier_id) })));
}));
purchaseInvoicesRouter.post("/", requireRoles(G.Stock), h(async (req, res) => {
  const b = body(req);
  const supplierId = int(b, "supplier_id") ?? 0, total = num(b, "total_amount") ?? 0, invDate = date(b, "invoice_date");
  if (!(str(b, "invoice_number") ?? "").trim()) throw badRequest("Enter the supplier's invoice number.");
  if (!(await db("suppliers").where({ id: supplierId }).first())) throw badRequest("Select a supplier.");
  if (!invDate) throw badRequest("Invoice date is required.");
  if (total <= 0) throw badRequest("Total amount must be above zero.");
  const now = new Date();
  const [r] = await db("purchase_invoices").insert({ invoice_number: str(b, "invoice_number")!.trim(), supplier_id: supplierId, goods_receipt_id: int(b, "goods_receipt_id"),
    invoice_date: invDate, total_amount: total, is_paid: false, notes: str(b, "notes"), created_at: now, updated_at: now }).returning("*");
  res.json(purchaseInvoice(r));
}));
purchaseInvoicesRouter.patch("/:id/pay", requireRoles(G.Manager), h(async (req, res) => {
  const id = idParam(req);
  if (!(await db("purchase_invoices").where({ id }).first())) throw notFound();
  const now = new Date();
  const [r] = await db("purchase_invoices").where({ id }).update({ is_paid: true, paid_at: now, updated_at: now }).returning("*");
  res.json(purchaseInvoice(r));
}));

export { drugOut, plain };
