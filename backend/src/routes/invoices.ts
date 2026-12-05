import { Router } from "express";
import bcrypt from "bcryptjs";
import { db, type Tx } from "../db/knex.js";
import { G, R, requireRoles } from "../lib/auth.js";
import { badRequest, body, bool, conflict, h, idParam, int, notFound, num, qDate, str, todayUtc, uid } from "../lib/http.js";
import { byId, E, enumIn, groupBy, invoice as invoiceOut } from "../lib/serialize.js";
import { consumeFifo, restore, sellable, sync, take, type Drug } from "../domain/batchStock.js";
import { directions, priceFor, saleUnitError, unitsPer, type FrequencyCode } from "../domain/dispensing.js";
import { openFor } from "../domain/shiftTotals.js";

export const invoicesRouter = Router();

/** Invoices with customer and items (optionally doctor, prescription and each item's drug). */
export async function loadInvoices(tx: Tx, rows: any[], full = false) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const items = await tx("invoice_items").whereIn("invoice_id", ids).orderBy("id");
  const customers = byId(await tx("customers").whereIn("id", rows.map((r) => r.customer_id).filter(Boolean)));
  const itemsBy = groupBy(items, "invoice_id");
  let doctors = new Map(), rxs = new Map(), drugs = new Map();
  if (full) {
    doctors = byId(await tx("doctors").whereIn("id", rows.map((r) => r.doctor_id).filter(Boolean)));
    rxs = byId(await tx("prescriptions").whereIn("id", rows.map((r) => r.prescription_id).filter(Boolean)));
    drugs = byId(await tx("drugs").whereIn("id", [...new Set(items.map((i) => i.drug_id))]));
  }
  return rows.map((r) => invoiceOut(r, { customer: customers.get(r.customer_id) ?? null, doctor: doctors.get(r.doctor_id) ?? null,
    prescription: rxs.get(r.prescription_id) ?? null, items: itemsBy.get(r.id) ?? [], itemDrugs: drugs }));
}

invoicesRouter.get("/", requireRoles(G.Pos), h(async (req, res) => {
  const q = db("invoices");
  const cid = Number(req.query.customerId);
  if (req.query.customerId !== undefined && Number.isInteger(cid)) q.where({ customer_id: cid });
  if (typeof req.query.status === "string") { const st = enumIn(E.invoiceStatus, req.query.status); q.where({ status: st ?? "__none__" }); }
  const from = qDate(req.query.from), to = qDate(req.query.to);
  if (from) q.where("created_at", ">=", from);
  if (to) q.where("created_at", "<=", to);
  res.json(await loadInvoices(db, await q.orderBy("created_at", "desc")));
}));

invoicesRouter.get("/:id", requireRoles(G.Pos), h(async (req, res) => {
  const inv = await db("invoices").where({ id: idParam(req) }).first();
  if (!inv) throw notFound();
  res.json((await loadInvoices(db, [inv], true))[0]);
}));

type ItemReq = { drug_id: number; quantity: number; unit_price: number; discount_rate: number; discount_amount: number; line_total: number;
  drug_batch_id: number | null; sale_unit: string; dose: number | null; frequency_code: string | null; days: number | null; directions: string | null };

invoicesRouter.post("/", requireRoles(G.Pos), h(async (req, res) => {
  const b = body(req), userId = uid(req)!;
  const rawItems = Array.isArray(b.items) ? (b.items as Record<string, unknown>[]) : [];
  if (!rawItems.length) throw badRequest("Invoice has no items");
  const items: ItemReq[] = rawItems.map((i) => ({
    drug_id: int(i, "drug_id") ?? 0, quantity: int(i, "quantity") ?? 0, unit_price: num(i, "unit_price") ?? 0, discount_rate: num(i, "discount_rate") ?? 0,
    discount_amount: num(i, "discount_amount") ?? 0, line_total: num(i, "line_total") ?? 0, drug_batch_id: int(i, "drug_batch_id"),
    sale_unit: str(i, "sale_unit") ?? "unit", dose: num(i, "dose"), frequency_code: str(i, "frequency_code"), days: int(i, "days"), directions: str(i, "directions"),
  }));
  const paymentMode = enumIn(E.paymentMode, str(b, "payment_mode"));
  if (!paymentMode) throw badRequest("Payment mode must be cash, card or other.");

  const out = await db.transaction(async (tx) => {
    // Sales are only taken inside an open POS shift
    const shift = await openFor(tx, userId);
    if (!shift) throw conflict("Start your shift before making a sale.", { code: "no_shift" });

    const today = todayUtc();
    const drugs = new Map<number, Drug>();
    let anyRegulated = false, anyHighAlert = false, anyNarcotic = false;
    // stock, expiry, selling rules and the chosen batch / price (rows locked for the sale)
    for (const id of [...new Set(items.map((i) => i.drug_id))].sort((a, z) => a - z)) {
      const drug = (await tx("drugs").where({ id }).forUpdate().first()) as Drug | undefined;
      if (!drug) throw badRequest(`Drug ${id} not found`);
      drugs.set(id, drug);
      const g = items.filter((i) => i.drug_id === id);
      if (g.some((i) => i.quantity <= 0)) throw badRequest(`Invalid quantity for ${drug.brand_name}`);
      for (const i of g) { const why = saleUnitError(drug, i.sale_unit, i.quantity); if (why) throw badRequest(why); }
      const base = (i: ItemReq) => i.quantity * unitsPer(drug, i.sale_unit);
      const batches = await sellable(tx, id, true);
      const avail = batches.reduce((s, x) => s + x.quantity_remaining, 0);
      if (avail < g.reduce((s, i) => s + base(i), 0)) throw badRequest(`Insufficient stock for ${drug.brand_name}: ${avail} sellable (expired batches excluded)`);
      for (const bid of [...new Set(g.filter((i) => i.drug_batch_id !== null).map((i) => i.drug_batch_id!))]) {
        const bt = batches.find((x) => x.id === bid);
        if (!bt) throw badRequest(`${drug.brand_name}: the selected batch is sold out or expired. Re-add the item.`);
        const lines = g.filter((i) => i.drug_batch_id === bid);
        if (bt.quantity_remaining < lines.reduce((s, i) => s + base(i), 0))
          throw badRequest(`${drug.brand_name} batch ${bt.batch_number}: only ${bt.quantity_remaining} left. Re-add the item.`);
        for (const i of lines) {
          const expected = priceFor(bt, drug, i.sale_unit);
          if (Math.abs(i.unit_price - expected) > 0.005)
            throw badRequest(`${drug.brand_name} batch ${bt.batch_number} is now priced Rs. ${expected.toFixed(2)} per ${i.sale_unit}. Re-add the item.`);
        }
      }
      if (!drug.is_active) throw badRequest(`${drug.brand_name} is inactive`);
      if (drug.is_prescription_only || drug.is_high_alert || drug.is_narcotic) anyRegulated = true;
      if (drug.is_high_alert) anyHighAlert = true;
      if (drug.is_narcotic) anyNarcotic = true;
    }

    // customer is mandatory and a scanned prescription is required for POM / High Alert / Narcotic
    const customerId = int(b, "customer_id"), doctorId = int(b, "doctor_id"), prescriptionId = int(b, "prescription_id");
    let customer: any = null;
    if (customerId !== null) {
      customer = await tx("customers").where({ id: customerId }).forUpdate().first();
      if (!customer) throw badRequest("Customer not found");
    }
    if (anyRegulated) {
      if (!customer) throw badRequest("A customer must be linked when selling POM, High Alert or Narcotic drugs.");
      if (prescriptionId === null) throw badRequest("A prescription must be linked when selling POM, High Alert or Narcotic drugs.");
      const rx = await tx("prescriptions").where({ id: prescriptionId }).first();
      if (!rx || !rx.is_active) throw badRequest("Prescription not found or inactive.");
      if (rx.customer_id !== customer.id) throw badRequest("The prescription belongs to a different customer.");
      if (!rx.scan_file_path) throw badRequest("The prescription has no scanned copy. Upload the scan before dispensing.");
      const issue = new Date(rx.issue_date + "T00:00:00Z");
      const valid = new Date(issue);
      if (!(rx.valid_days ?? 0) && !(rx.valid_months ?? 0)) valid.setUTCMonth(valid.getUTCMonth() + 1);
      else { valid.setUTCDate(valid.getUTCDate() + (rx.valid_days ?? 0)); valid.setUTCMonth(valid.getUTCMonth() + (rx.valid_months ?? 0)); }
      const validUntil = valid.toISOString().slice(0, 10);
      if (today > validUntil) throw badRequest(`The prescription expired on ${validUntil}.`);
      if (rx.reproduce_type === "OneTime" && (await tx("invoices").where({ prescription_id: rx.id }).whereNot({ status: "Cancelled" }).first()))
        throw badRequest("This one-time prescription has already been dispensed.");
    }
    if (anyNarcotic && doctorId === null) throw badRequest("Narcotic drugs need the prescribing doctor (SLMC registered) to be linked.");
    if (doctorId !== null) {
      const doc = await tx("doctors").where({ id: doctorId }).first();
      if (!doc) throw badRequest("Doctor not found");
      if (anyNarcotic && !doc.slmc_reg_no?.trim()) throw badRequest("The doctor has no SLMC Registration Number on record.");
    }
    // High Alert / Narcotic: validated and confirmed by a pharmacist
    let verifiedBy: number | null = null;
    if (anyHighAlert || anyNarcotic) {
      const vu = str(b, "verifier_username");
      if (vu?.trim()) {
        const v = await tx("users").where({ username: vu, is_active: true }).first();
        if (!v || v.user_type === R.StockManager || !(await bcrypt.compare(str(b, "verifier_password") ?? "", v.hashed_password)))
          throw badRequest("Pharmacist verification failed.");
        verifiedBy = v.id;
      } else if (bool(b, "pharmacist_verified") === true) verifiedBy = userId;
      else throw badRequest("High Alert / Narcotic items must be verified by a pharmacist.");
    }

    const now = new Date();
    const total = num(b, "total_amount") ?? 0;
    const points = customer && total > 0 ? Math.floor(total / 100) : 0;   // loyalty: 1 point per Rs. 100
    const [inv] = await tx("invoices").insert({
      invoice_number: `INV-${Date.now()}`, customer_id: customerId, doctor_id: doctorId, prescription_id: prescriptionId,
      subtotal: num(b, "subtotal") ?? 0, discount_amount: num(b, "discount_amount") ?? 0, tax_rate: num(b, "tax_rate") ?? 0, tax_amount: num(b, "tax_amount") ?? 0,
      total_amount: total, payment_mode: paymentMode, status: "Completed", notes: str(b, "notes"), served_by_user_id: userId, verified_by_user_id: verifiedBy,
      loyalty_points_earned: points, shift_id: shift.id, created_at: now, updated_at: now,
    }).returning("*");
    const freqs = new Map<string, FrequencyCode>((await tx("frequency_codes")).map((f) => [f.code, f]));
    for (const i of items) {
      const drug = drugs.get(i.drug_id)!;
      const per = unitsPer(drug, i.sale_unit), baseQty = i.quantity * per;
      let batchId: number;
      if (i.drug_batch_id !== null) {
        const bt = await tx("drug_batches").where({ id: i.drug_batch_id }).first();
        await take(tx, bt, drug, baseQty);
        batchId = bt.id;
      } else batchId = (await consumeFifo(tx, drug, baseQty))[0].batch.id;
      let dir = i.directions;
      if (dir === null && (i.dose ?? 0) > 0 && (i.days ?? 0) > 0 && i.frequency_code) {
        const f = freqs.get(i.frequency_code);
        if (f) dir = directions(drug, i.dose!, f, i.days!);
      }
      await tx("invoice_items").insert({ invoice_id: inv.id, drug_id: i.drug_id, drug_batch_id: batchId, sale_unit: i.sale_unit, units_per_sale_unit: per,
        dose: i.dose, frequency_code: i.frequency_code, days: i.days, directions: dir, quantity: i.quantity, unit_price: i.unit_price,
        discount_rate: i.discount_rate, discount_amount: i.discount_amount, line_total: i.line_total });
      await tx("stock_movements").insert({ drug_id: i.drug_id, movement_type: "Sale", quantity: -baseQty, reference_type: "Invoice", reference_id: inv.id,
        performed_by_user_id: userId, created_at: now });
    }
    if (customer && points > 0) await tx("customers").where({ id: customer.id }).update({ loyalty_points: Number(customer.loyalty_points) + points, updated_at: now });
    await sync(tx, ...drugs.keys());
    return (await loadInvoices(tx, [inv]))[0];
  });
  res.json(out);
}));

invoicesRouter.post("/:id/cancel", requireRoles(G.Pos), h(async (req, res) => {
  const id = idParam(req), reason = str(body(req), "reason");
  const out = await db.transaction(async (tx) => {
    const inv = await tx("invoices").where({ id }).forUpdate().first();
    if (!inv) throw notFound();
    if (inv.status === "Cancelled") throw badRequest("Invoice already cancelled");
    const now = new Date();
    const [upd] = await tx("invoices").where({ id }).update({ status: "Cancelled", cancelled_at: now, cancellation_reason: reason, updated_at: now }).returning("*");
    if (inv.customer_id && inv.loyalty_points_earned > 0) {
      const c = await tx("customers").where({ id: inv.customer_id }).forUpdate().first();
      if (c) await tx("customers").where({ id: c.id }).update({ loyalty_points: Math.max(0, Number(c.loyalty_points) - inv.loyalty_points_earned), updated_at: now });
    }
    const items = await tx("invoice_items").where({ invoice_id: id });
    for (const it of items) {
      const drug = (await tx("drugs").where({ id: it.drug_id }).forUpdate().first()) as Drug | undefined;
      if (drug) await restore(tx, drug, it.drug_batch_id, it.quantity * Math.max(it.units_per_sale_unit, 1));
    }
    await sync(tx, ...items.map((i) => i.drug_id));
    return (await loadInvoices(tx, [upd]))[0];
  });
  res.json(out);
}));
