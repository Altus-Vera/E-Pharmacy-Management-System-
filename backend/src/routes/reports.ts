import { Router } from "express";
import { db } from "../db/knex.js";
import { G, requireRoles } from "../lib/auth.js";
import { addDays, badRequest, h, notFound, qDate, qInt, startOfUtcDay, todayUtc, ymd } from "../lib/http.js";
import { byId, drug as drugOut, enumOut, groupBy, invoice as invoiceOut, purchaseOrder } from "../lib/serialize.js";
import { loadDrugs } from "./drugs.js";

export const reportsRouter = Router();
const r2 = (n: number) => Math.round(n * 100) / 100;
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
const dayNo = (ymdStr: string) => Math.round(Date.parse(ymdStr + "T00:00:00Z") / 86400000);

reportsRouter.get("/dashboard", h(async (_req, res) => {
  const start = startOfUtcDay(new Date()), end = addDays(start, 1);
  const exp = ymd(addDays(new Date(), 90));
  const one = async (q: any) => Number((await q.first())?.n ?? 0);
  const [totalDrugs, lowStock, expiring, todaySales, customers, pendingPo] = await Promise.all([
    one(db("drugs").where({ is_active: true }).count({ n: "*" })),
    one(db("drugs").where({ is_active: true }).andWhere((w) => w.whereRaw("quantity <= reorder_level").orWhereRaw("quantity <= low_stock_threshold")).count({ n: "*" })),
    one(db("drugs").whereNotNull("expiry_date").andWhere("expiry_date", "<=", exp).count({ n: "*" })),
    one(db("invoices").where("created_at", ">=", start).andWhere("created_at", "<", end).andWhere({ status: "Completed" }).sum({ n: "total_amount" })),
    one(db("customers").where({ is_active: true }).count({ n: "*" })),
    one(db("purchase_orders").where({ status: "Submitted" }).count({ n: "*" })),
  ]);
  res.json({ total_drugs: totalDrugs, low_stock_count: lowStock, expiring_soon_count: expiring, today_sales: todaySales, total_customers: customers, pending_purchase_orders: pendingPo });
}));

// everything below: stock roles
reportsRouter.use(requireRoles(G.Stock));

reportsRouter.get("/sales", h(async (req, res) => {
  const seesPatients = G.Pos.includes(req.user!.role as never);
  const start = qDate(req.query.from) ?? addDays(new Date(), -30), end = qDate(req.query.to) ?? new Date();
  const inv = await db("invoices").where("created_at", ">=", start).andWhere("created_at", "<=", end).andWhere({ status: "Completed" }).orderBy("created_at", "desc");
  const cs = seesPatients ? byId(await db("customers").whereIn("id", inv.map((i) => i.customer_id).filter(Boolean))) : new Map();
  const items = groupBy(await db("invoice_items").whereIn("invoice_id", inv.map((i) => i.id)), "invoice_id");
  res.json(inv.map((i) => invoiceOut(seesPatients ? i : { ...i, customer_id: null, doctor_id: null, prescription_id: null }, { customer: cs.get(i.customer_id), items: items.get(i.id) ?? [] })));
}));
reportsRouter.get("/stock", h(async (_req, res) => {
  const drugs = await db("drugs").where({ is_active: true }).orderByRaw("lower(brand_name)");
  const cats = byId(await db("drug_categories"));
  res.json(drugs.map((d) => drugOut(d, { category: cats.get(d.category_id) })));
}));
reportsRouter.get("/purchase", h(async (req, res) => {
  const start = qDate(req.query.from) ?? addDays(new Date(), -30), end = qDate(req.query.to) ?? new Date();
  const pos = await db("purchase_orders").where("created_at", ">=", start).andWhere("created_at", "<=", end).orderBy("created_at", "desc");
  const sups = byId(await db("suppliers")), items = groupBy(await db("purchase_order_items").whereIn("purchase_order_id", pos.map((p) => p.id)), "purchase_order_id");
  res.json(pos.map((p) => purchaseOrder(p, { supplier: sups.get(p.supplier_id), items: items.get(p.id) ?? [] })));
}));

const drugRow = (d: any) => ({ id: d.id, drug_id: d.id, item_code: d.item_code, brand_name: d.brand_name, generic_name: d.generic_name, strength: d.strength,
  dosage_form: enumOut(d.dosage_form), batch_number: d.batch_number, expiry_date: d.expiry_date, unit_price: d.unit_price, quantity: d.quantity, current_stock: d.quantity,
  low_stock_threshold: d.low_stock_threshold, reorder_level: d.reorder_level, is_prescription_only: d.is_prescription_only, is_high_alert: d.is_high_alert,
  is_narcotic: d.is_narcotic, stock_value: r2(d.quantity * d.unit_price) });

reportsRouter.get("/near-expiry", h(async (req, res) => {
  const today = todayUtc(), limit = ymd(addDays(new Date(today + "T00:00:00Z"), qInt(req.query.days, 90)));
  const drugs = await db("drugs").where({ is_active: true }).whereNotNull("expiry_date").andWhere("expiry_date", "<=", limit).orderBy([{ column: "expiry_date" }, { column: "id" }]);
  res.json(drugs.map((d) => ({ id: d.id, drug_id: d.id, item_code: d.item_code, brand_name: d.brand_name, generic_name: d.generic_name, strength: d.strength,
    batch_number: d.batch_number, expiry_date: d.expiry_date, quantity: d.quantity, unit_price: d.unit_price, stock_value: r2(d.quantity * d.unit_price),
    days_left: dayNo(d.expiry_date) - dayNo(today) })));
}));
reportsRouter.get("/low-stock", h(async (_req, res) => {
  const drugs = await db("drugs").where({ is_active: true }).andWhere((w) => w.whereRaw("quantity <= low_stock_threshold").orWhereRaw("quantity <= reorder_level")).orderBy([{ column: "quantity" }, { column: "id" }]);
  res.json(drugs.map(drugRow));
}));
async function moving(days: number) {
  const since = addDays(new Date(), -days);
  const agg = await db("invoice_items as it").join("invoices as i", "i.id", "it.invoice_id").where("i.status", "Completed").andWhere("i.created_at", ">=", since)
    .groupBy("it.drug_id").select("it.drug_id", db.raw("SUM(it.quantity)::int AS qty"), db.raw("SUM(it.line_total) AS rev"), db.raw("COUNT(DISTINCT i.id)::int AS tx"));
  const a = new Map(agg.map((x) => [x.drug_id, x]));
  const drugs = await db("drugs").where({ is_active: true }).orderBy("id");
  return drugs.map((d) => { const x = a.get(d.id); return { drug_id: d.id, item_code: d.item_code, brand_name: d.brand_name, generic_name: d.generic_name, strength: d.strength,
    total_sold: x ? Number(x.qty) : 0, transaction_count: x ? Number(x.tx) : 0, revenue: x ? Number(x.rev) : 0, current_stock: d.quantity }; });
}
reportsRouter.get("/fast-moving", h(async (req, res) => {
  const rows = (await moving(qInt(req.query.days, 30))).filter((r) => r.total_sold > 0).sort((a, b) => b.total_sold - a.total_sold);
  res.json(rows.slice(0, qInt(req.query.top, 50)));
}));
reportsRouter.get("/slow-moving", h(async (req, res) =>
  res.json((await moving(qInt(req.query.days, 30))).filter((r) => r.total_sold <= 5 && r.current_stock > 0).sort((a, b) => a.total_sold - b.total_sold || b.current_stock - a.current_stock))));
reportsRouter.get("/stock-valuation", h(async (_req, res) => {
  const drugs = await db("drugs").where({ is_active: true }).orderByRaw("lower(brand_name)");
  res.json({ generated_at: new Date(), total_items: drugs.length, total_units: sum(drugs, (d) => d.quantity), total_stock_value: r2(sum(drugs, (d) => d.quantity * d.unit_price)), items: drugs.map(drugRow) });
}));
reportsRouter.get("/stock-taking", h(async (_req, res) =>
  res.json((await db("drugs").where({ is_active: true }).orderByRaw("lower(brand_name)").orderBy("item_code")).map(drugRow))));
reportsRouter.get("/sales-summary", h(async (req, res) => {
  const start = qDate(req.query.date_from) ?? addDays(startOfUtcDay(new Date()), -30);
  const end = addDays(startOfUtcDay(qDate(req.query.date_to) ?? new Date()), 1);
  const inv = await db("invoices").where("created_at", ">=", start).andWhere("created_at", "<", end).orderBy("created_at", "desc");
  const done = inv.filter((i) => i.status === "Completed");
  const byMode: Record<string, number> = {};
  for (const i of done) { const k = String(i.payment_mode).toLowerCase(); byMode[k] = r2((byMode[k] ?? 0) + i.total_amount); }
  res.json({ date_from: start, date_to: addDays(end, -1), completed_invoices: done.length, cancelled_invoices: inv.length - done.length,
    total_revenue: r2(sum(done, (i) => i.total_amount)), total_discount: r2(sum(done, (i) => i.discount_amount)), total_tax: r2(sum(done, (i) => i.tax_amount)),
    by_payment_mode: byMode, invoices: inv.map((i) => ({ id: i.id, invoice_number: i.invoice_number, created_at: i.created_at, payment_mode: enumOut(i.payment_mode),
      status: enumOut(i.status), discount_amount: i.discount_amount, total_amount: i.total_amount })) });
}));
/** Daily / weekly / monthly stock movement report. */
reportsRouter.get("/stock-movement", h(async (req, res) => {
  const period = typeof req.query.period === "string" ? req.query.period : "daily";
  const anchor = startOfUtcDay(qDate(req.query.date) ?? new Date());
  const start = period === "weekly" ? addDays(anchor, -((anchor.getUTCDay() + 6) % 7)) : period === "monthly" ? new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1)) : anchor;
  const end = period === "weekly" ? addDays(start, 7) : period === "monthly" ? new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)) : addDays(start, 1);
  const mv = await db("stock_movements").where("created_at", ">=", start).andWhere("created_at", "<", end);
  const drugs = byId(await db("drugs"));
  const rows = [...groupBy(mv, "drug_id")].map(([id, g]) => {
    const d = drugs.get(id);
    const s = (t: string) => sum(g.filter((m) => m.movement_type === t), (m) => m.quantity);
    return { drug_id: id, item_code: d?.item_code ?? null, brand_name: d?.brand_name ?? null, received: s("Purchase") + s("TransferIn"), sold: -s("Sale"),
      adjusted: s("Adjustment"), returned_to_supplier: -s("ReturnToSupplier"), transferred_out: -s("TransferOut"), net_change: sum(g, (m) => m.quantity), current_stock: d?.quantity ?? 0 };
  }).sort((a, b) => String(a.brand_name ?? "").localeCompare(String(b.brand_name ?? "")));
  res.json({ period, start, end: addDays(end, -1), rows });
}));

// ── pharmacy-chain listings ──
const LISTINGS = [
  ["purchase-requisitions", "Purchase Requisition Listing"], ["purchase-orders", "Purchase Order Listing"], ["pending-purchase-orders", "Pending Purchase Orders"],
  ["cancelled-purchase-orders", "Purchase Order (Cancelled) Listing"], ["purchase-summary", "Purchase Summary"], ["goods-receipts", "Goods Receipt Listing"],
  ["goods-receipts-category", "Goods Receipt (Category Wise) Listing"], ["goods-receipts-free", "Goods Receipt (Free) Quantity Listing"],
  ["supplier-grn", "Supplier Wise GRN Listing"], ["supplier-items", "Supplier Wise Item Listing"], ["supplier-returns", "Supplier Returns Listing"],
  ["goods-transfers", "Goods Transfer Listing"], ["stock-balance", "Stock Balance Report"], ["stock-taking", "Stock Taking Report A to Z"],
  ["stock-valuation-asat", "Stock Valuation As At Date"], ["bin-card", "BIN Card Report"], ["stock-age-qty", "Stock Age Analysis Report (Quantity)"],
  ["stock-age-value", "Stock Age Analysis Value Report"], ["expiry-dates", "Stocks Expiry Dates Listing"], ["reorder-items", "Re Order Level Items"],
  ["cancelled-invoices", "Cancelled Invoice Listing"], ["cashier-invoices", "Cashier wise Invoice Listing"], ["category-sales", "Category wise Sales Listing"],
  ["supplier-sales", "Supplier wise Sales Listing"],
];
reportsRouter.get("/listings", (_req, res) => res.json(LISTINGS.map(([key, label]) => ({ key, label }))));

type Col = { key: string; label: string; type: string };
const C = (key: string, label: string, type = "text"): Col => ({ key, label, type });
const listing = (title: string, columns: Col[], rows: unknown[]) => ({ title, columns, rows });
const money2 = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

reportsRouter.get("/listings/:key", h(async (req, res) => {
  const key = req.params.key;
  const start = qDate(req.query.from) ?? addDays(startOfUtcDay(new Date()), -30);
  const end = addDays(startOfUtcDay(qDate(req.query.to) ?? new Date()), 1);
  const dStart = ymd(start), dEnd = ymd(end), today = todayUtc();
  const drugsList = await db("drugs").orderBy("id");
  const drugs = byId(drugsList), cats = byId(await db("drug_categories"));
  const sups = new Map((await db("suppliers").select("id", "name")).map((s) => [s.id, s.name as string]));
  const users = new Map((await db("users").select("id", "name")).map((u) => [u.id, u.name as string]));
  const Drug = (id: number) => { const d = drugs.get(id); return d ? `${d.brand_name} (${d.item_code})` : `#${id}`; };
  const Sup = (id: number | null) => (id !== null && sups.has(id) ? sups.get(id)! : "—");
  const Usr = (id: number | null) => (id !== null && users.has(id) ? users.get(id)! : "—");
  const Cat = (id: number) => { const d = drugs.get(id); return d ? cats.get(d.category_id)?.name ?? "Uncategorised" : "—"; };
  const active = drugsList.filter((d) => d.is_active);   // id order, like before; each listing sorts as it needs
  const activeByName = [...active].sort((a, b) => a.brand_name.localeCompare(b.brand_name));
  const poValue = (items: any[]) => r2(sum(items, (i) => i.quantity_ordered * i.unit_cost));
  const grnValue = (items: any[]) => r2(sum(items.filter((i) => !i.is_free_goods), (i) => i.quantity_received * i.unit_cost));

  switch (key) {
    case "purchase-requisitions": {
      const r = await db("purchase_requisitions").where("created_at", ">=", start).andWhere("created_at", "<", end).orderBy("created_at", "desc");
      return res.json(listing("Purchase Requisition Listing", [C("number", "Req #"), C("date", "Date", "date"), C("drug", "Drug"), C("qty", "Qty", "num"), C("status", "Status"), C("by", "Requested By")],
        r.map((x) => ({ number: x.requisition_number, date: x.created_at, drug: Drug(x.drug_id), qty: x.quantity_requested, status: x.status, by: Usr(x.requested_by_user_id) }))));
    }
    case "purchase-orders": case "pending-purchase-orders": case "cancelled-purchase-orders": {
      const q = db("purchase_orders");
      if (key === "pending-purchase-orders") q.whereIn("status", ["Draft", "Submitted", "PartiallyReceived"]);
      else q.where("order_date", ">=", dStart).andWhere("order_date", "<", dEnd);
      if (key === "cancelled-purchase-orders") q.where({ status: "Cancelled" });
      const r = await q.orderBy("order_date", "desc");
      const items = groupBy(await db("purchase_order_items").whereIn("purchase_order_id", r.map((p) => p.id)), "purchase_order_id");
      const title = key === "pending-purchase-orders" ? "Pending Purchase Orders" : key === "cancelled-purchase-orders" ? "Purchase Order (Cancelled) Listing" : "Purchase Order Listing";
      return res.json(listing(title, [C("number", "PO #"), C("date", "Order Date", "date"), C("expected", "Expected", "date"), C("supplier", "Supplier"), C("lines", "Lines", "num"), C("value", "Value", "money"), C("status", "Status")],
        r.map((p) => ({ number: p.order_number, date: p.order_date, expected: p.expected_delivery_date, supplier: Sup(p.supplier_id), lines: (items.get(p.id) ?? []).length, value: poValue(items.get(p.id) ?? []), status: p.status }))));
    }
    case "purchase-summary": {
      const g = await db("goods_receipts").where("received_date", ">=", dStart).andWhere("received_date", "<", dEnd);
      const gi = groupBy(await db("goods_receipt_items").whereIn("goods_receipt_id", g.map((x) => x.id)), "goods_receipt_id");
      const inv = await db("purchase_invoices").where("invoice_date", ">=", dStart).andWhere("invoice_date", "<", dEnd);
      const rows = [...sups.keys()].map((sid) => ({ supplier: Sup(sid), grns: g.filter((x) => x.supplier_id === sid).length,
        received_value: r2(sum(g.filter((x) => x.supplier_id === sid), (x) => grnValue(gi.get(x.id) ?? []))),
        invoiced: r2(sum(inv.filter((x) => x.supplier_id === sid), (x) => x.total_amount)), unpaid: r2(sum(inv.filter((x) => x.supplier_id === sid && !x.is_paid), (x) => x.total_amount)) }))
        .filter((r) => r.grns > 0 || r.invoiced > 0).sort((a, b) => b.received_value - a.received_value);
      return res.json(listing("Purchase Summary", [C("supplier", "Supplier"), C("grns", "GRNs", "num"), C("received_value", "Received Value", "money"), C("invoiced", "Invoiced", "money"), C("unpaid", "Unpaid", "money")], rows));
    }
    case "goods-receipts": case "supplier-grn": case "goods-receipts-category": case "goods-receipts-free": {
      const g = await db("goods_receipts").where("received_date", ">=", dStart).andWhere("received_date", "<", dEnd).orderBy("received_date", "desc");
      const gi = groupBy(await db("goods_receipt_items").whereIn("goods_receipt_id", g.map((x) => x.id)), "goods_receipt_id");
      if (key === "goods-receipts")
        return res.json(listing("Goods Receipt Listing", [C("number", "GRN #"), C("date", "Received", "date"), C("supplier", "Supplier"), C("lines", "Lines", "num"), C("value", "Value", "money"), C("by", "Received By")],
          g.map((x) => ({ number: x.grn_number, date: x.received_date, supplier: Sup(x.supplier_id), lines: (gi.get(x.id) ?? []).length, value: grnValue(gi.get(x.id) ?? []), by: Usr(x.received_by_user_id) }))));
      if (key === "supplier-grn")
        return res.json(listing("Supplier Wise GRN Listing", [C("supplier", "Supplier"), C("grns", "GRNs", "num"), C("units", "Units", "num"), C("value", "Value", "money"), C("last", "Last Receipt", "date")],
          [...groupBy(g, "supplier_id")].map(([sid, xs]) => { const its = xs.flatMap((x) => gi.get(x.id) ?? []);
            return { supplier: Sup(sid), grns: xs.length, units: sum(its, (i) => i.quantity_received), value: grnValue(its), last: xs.map((x) => x.received_date).sort().at(-1) }; })
            .sort((a, b) => a.supplier.localeCompare(b.supplier))));
      const lines = g.flatMap((x) => (gi.get(x.id) ?? []).map((i) => ({ grn: x, i })));
      if (key === "goods-receipts-free")
        return res.json(listing("Goods Receipt (Free) Quantity Listing", [C("number", "GRN #"), C("date", "Received", "date"), C("supplier", "Supplier"), C("drug", "Drug"), C("free_qty", "Free Qty", "num"), C("value", "Est. Value", "money")],
          lines.filter((l) => l.i.is_free_goods).map((l) => ({ number: l.grn.grn_number, date: l.grn.received_date, supplier: Sup(l.grn.supplier_id), drug: Drug(l.i.drug_id), free_qty: l.i.quantity_received, value: r2(l.i.quantity_received * l.i.unit_cost) }))));
      const byCat = new Map<string, typeof lines>();
      for (const l of lines) { const c = Cat(l.i.drug_id); byCat.set(c, [...(byCat.get(c) ?? []), l]); }
      return res.json(listing("Goods Receipt (Category Wise) Listing", [C("category", "Category"), C("lines", "Lines", "num"), C("units", "Units", "num"), C("value", "Value", "money")],
        [...byCat].map(([c, ls]) => ({ category: c, lines: ls.length, units: sum(ls, (l) => l.i.quantity_received), value: grnValue(ls.map((l) => l.i)) })).sort((a, b) => a.category.localeCompare(b.category))));
    }
    case "supplier-items":
      return res.json(listing("Supplier Wise Item Listing", [C("supplier", "Supplier"), C("item_code", "Code"), C("drug", "Drug"), C("stock", "Stock", "num"), C("price", "Unit Price", "money")],
        [...active].sort((a, b) => Sup(a.supplier_id).localeCompare(Sup(b.supplier_id)) || a.brand_name.localeCompare(b.brand_name))
          .map((d) => ({ supplier: Sup(d.supplier_id), item_code: d.item_code, drug: d.brand_name, stock: d.quantity, price: d.unit_price }))));
    case "supplier-returns": {
      const r = await db("supplier_returns").where("created_at", ">=", start).andWhere("created_at", "<", end).orderBy("created_at", "desc");
      return res.json(listing("Supplier Returns Listing", [C("number", "Return #"), C("date", "Date", "date"), C("supplier", "Supplier"), C("drug", "Drug"), C("qty", "Qty", "num"), C("value", "Value", "money"), C("reason", "Reason")],
        r.map((x) => ({ number: x.return_number, date: x.created_at, supplier: Sup(x.supplier_id), drug: Drug(x.drug_id), qty: x.quantity, value: r2(x.quantity * x.unit_cost), reason: x.reason }))));
    }
    case "goods-transfers": {
      const outs = new Map((await db("outlets").select("id", "name")).map((o) => [o.id, o.name]));
      const r = await db("stock_transfers").where("created_at", ">=", start).andWhere("created_at", "<", end).orderBy("created_at", "desc");
      return res.json(listing("Goods Transfer Listing", [C("number", "Transfer #"), C("date", "Date", "date"), C("from", "From"), C("to", "To"), C("drug", "Drug"), C("qty", "Qty", "num"), C("status", "Status")],
        r.map((x) => ({ number: x.transfer_number, date: x.created_at, from: outs.get(x.from_outlet_id) ?? "—", to: outs.get(x.to_outlet_id) ?? "—", drug: Drug(x.drug_id), qty: x.quantity, status: x.status }))));
    }
    case "stock-balance": case "stock-taking":
      return res.json(listing(key === "stock-balance" ? "Stock Balance Report" : "Stock Taking Report A to Z",
        [C("item_code", "Code"), C("drug", "Drug"), C("generic", "Generic"), C("batch", "Batch"), C("expiry", "Expiry", "date"), C("stock", "System Qty", "num"), C("counted", "Counted"), C("value", "Value", "money")],
        activeByName.map((d) => ({ item_code: d.item_code, drug: d.brand_name, generic: d.generic_name, batch: d.batch_number, expiry: d.expiry_date, stock: d.quantity, counted: "", value: r2(d.quantity * d.unit_price) }))));
    case "stock-valuation-asat": {
      const at = addDays(startOfUtcDay(qDate(req.query.asAt) ?? new Date()), 1);
      const later = new Map((await db("stock_movements").where("created_at", ">=", at).groupBy("drug_id").select("drug_id", db.raw("SUM(quantity)::int AS q"))).map((x) => [x.drug_id, Number(x.q)]));
      const rows = active.map((d) => { const qty = d.quantity - (later.get(d.id) ?? 0); return { item_code: d.item_code, drug: d.brand_name, qty, price: d.unit_price, value: r2(qty * d.unit_price) }; })
        .sort((a, b) => a.drug.localeCompare(b.drug));
      return res.json(listing(`Stock Valuation As At ${ymd(addDays(at, -1))} (total Rs. ${money2(sum(rows, (r) => r.value))})`,
        [C("item_code", "Code"), C("drug", "Drug"), C("qty", "Qty", "num"), C("price", "Unit Price", "money"), C("value", "Value", "money")], rows));
    }
    case "bin-card": {
      const drugId = Number(req.query.drugId);
      if (req.query.drugId === undefined || !Number.isInteger(drugId)) throw badRequest("Choose a drug for the BIN card.");
      const mv = await db("stock_movements").where({ drug_id: drugId }).orderBy("created_at");
      let balance = (drugs.get(drugId)?.quantity ?? 0) - sum(mv, (m) => m.quantity);   // opening balance before the first movement
      const rows = mv.map((m) => { balance += m.quantity; return { date: m.created_at, type: m.movement_type, reference: `${m.reference_type} ${m.reference_id ?? ""}`.trim(),
        received: m.quantity > 0 ? m.quantity : 0, issued: m.quantity < 0 ? -m.quantity : 0, balance, by: Usr(m.performed_by_user_id), notes: m.notes }; });
      return res.json(listing(`BIN Card — ${Drug(drugId)}`, [C("date", "Date", "date"), C("type", "Type"), C("reference", "Reference"), C("received", "In", "num"), C("issued", "Out", "num"), C("balance", "Balance", "num"), C("by", "By"), C("notes", "Notes")], rows));
    }
    case "stock-age-qty": case "stock-age-value": {
      const lastIn = new Map((await db("stock_movements").where("quantity", ">", 0).whereIn("movement_type", ["Purchase", "TransferIn"]).groupBy("drug_id")
        .select("drug_id", db.raw("MAX(created_at) AS at"))).map((x) => [x.drug_id, x.at as Date]));
      const isValue = key === "stock-age-value";
      const rows = active.filter((d) => d.quantity > 0).map((d) => {
        const since: Date = lastIn.get(d.id) ?? d.created_at;
        const age = Math.floor((Date.now() - +since) / 86400000);
        const v = isValue ? r2(d.quantity * d.unit_price) : d.quantity;
        return { item_code: d.item_code, drug: d.brand_name, last_received: since, age_days: age, b0_30: age <= 30 ? v : 0, b31_60: age > 30 && age <= 60 ? v : 0,
          b61_90: age > 60 && age <= 90 ? v : 0, b91_180: age > 90 && age <= 180 ? v : 0, b180: age > 180 ? v : 0 };
      }).sort((a, b) => b.age_days - a.age_days);
      const t2 = isValue ? "money" : "num";
      return res.json(listing(isValue ? "Stock Age Analysis Value Report (Age by Transaction Date)" : "Stock Age Analysis Report (Quantity)",
        [C("item_code", "Code"), C("drug", "Drug"), C("last_received", "Last Received", "date"), C("age_days", "Age (days)", "num"),
          C("b0_30", "0–30", t2), C("b31_60", "31–60", t2), C("b61_90", "61–90", t2), C("b91_180", "91–180", t2), C("b180", "180+", t2)], rows));
    }
    case "expiry-dates":
      return res.json(listing("Stocks Expiry Dates Listing", [C("expiry", "Expiry", "date"), C("days_left", "Days Left", "num"), C("item_code", "Code"), C("drug", "Drug"), C("batch", "Batch"), C("stock", "Qty", "num"), C("value", "Value", "money")],
        active.filter((d) => d.expiry_date).sort((a, b) => a.expiry_date.localeCompare(b.expiry_date))
          .map((d) => ({ expiry: d.expiry_date, days_left: dayNo(d.expiry_date) - dayNo(today), item_code: d.item_code, drug: d.brand_name, batch: d.batch_number, stock: d.quantity, value: r2(d.quantity * d.unit_price) }))));
    case "reorder-items":
      return res.json(listing("Re Order Level Items", [C("item_code", "Code"), C("drug", "Drug"), C("supplier", "Supplier"), C("stock", "Stock", "num"), C("reorder", "Reorder Level", "num"), C("suggested", "Suggested Order", "num")],
        active.filter((d) => d.quantity <= d.reorder_level).sort((a, b) => a.quantity - b.quantity)
          .map((d) => ({ item_code: d.item_code, drug: d.brand_name, supplier: Sup(d.supplier_id), stock: d.quantity, reorder: d.reorder_level, suggested: Math.max(d.reorder_level * 2 - d.quantity, 1) }))));
    case "cancelled-invoices": {
      const r = await db("invoices").where({ status: "Cancelled" }).andWhere("created_at", ">=", start).andWhere("created_at", "<", end).orderBy("cancelled_at", "desc");
      return res.json(listing("Cancelled Invoice Listing", [C("number", "Invoice #"), C("date", "Invoice Date", "date"), C("cancelled", "Cancelled", "date"), C("amount", "Amount", "money"), C("cashier", "Cashier"), C("reason", "Reason")],
        r.map((i) => ({ number: i.invoice_number, date: i.created_at, cancelled: i.cancelled_at, amount: i.total_amount, cashier: Usr(i.served_by_user_id), reason: i.cancellation_reason }))));
    }
    case "cashier-invoices": {
      const r = await db("invoices").where("created_at", ">=", start).andWhere("created_at", "<", end);
      const groups = new Map<number | null, any[]>();
      for (const i of r) groups.set(i.served_by_user_id, [...(groups.get(i.served_by_user_id) ?? []), i]);
      return res.json(listing("Cashier wise Invoice Listing", [C("cashier", "Cashier"), C("invoices", "Invoices", "num"), C("cancelled", "Cancelled", "num"), C("cash", "Cash", "money"), C("card", "Card", "money"), C("other", "Other", "money"), C("total", "Net Sales", "money")],
        [...groups].map(([u, g]) => { const ok = g.filter((i) => i.status === "Completed"); const m = (pm: string) => r2(sum(ok.filter((i) => i.payment_mode === pm), (i) => i.total_amount));
          return { cashier: Usr(u), invoices: ok.length, cancelled: g.length - ok.length, cash: m("Cash"), card: m("Card"), other: m("Other"), total: r2(sum(ok, (i) => i.total_amount)) }; })
          .sort((a, b) => b.total - a.total)));
    }
    case "category-sales": case "supplier-sales": {
      const lines = await db("invoice_items as it").join("invoices as i", "i.id", "it.invoice_id").where("i.status", "Completed").andWhere("i.created_at", ">=", start).andWhere("i.created_at", "<", end).select("it.*");
      const by = key === "category-sales" ? Cat : (id: number) => { const d = drugs.get(id); return d ? Sup(d.supplier_id) : "—"; };
      const groups = new Map<string, any[]>();
      for (const l of lines) { const k = by(l.drug_id); groups.set(k, [...(groups.get(k) ?? []), l]); }
      return res.json(listing(key === "category-sales" ? "Category wise Sales Listing" : "Supplier wise Sales Listing",
        [C("group", key === "category-sales" ? "Category" : "Supplier"), C("items", "Distinct Items", "num"), C("units", "Units Sold", "num"), C("discount", "Discount", "money"), C("revenue", "Revenue", "money")],
        [...groups].map(([g, ls]) => ({ group: g, items: new Set(ls.map((l) => l.drug_id)).size, units: sum(ls, (l) => l.quantity), discount: r2(sum(ls, (l) => l.discount_amount)), revenue: r2(sum(ls, (l) => l.line_total)) }))
          .sort((a, b) => b.revenue - a.revenue)));
    }
    default: throw notFound(`Unknown report '${key}'`);
  }
}));

export { loadDrugs };
