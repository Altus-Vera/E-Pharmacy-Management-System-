import { beforeAll, describe, expect, it } from "vitest";
import { as, db, login, resetDb } from "./helpers.js";

type Api = ReturnType<typeof as>;
let admin: Api, cashier: Api, stock: Api;
let supplierId: number, drugId: number, rxDrugId: number, customerId: number, shiftId: number, invoiceId: number;

const qty = async (id: number) => (await admin.get(`/api/drugs/${id}`)).body.quantity as number;
const ok = (r: { status: number; body: unknown }, code = 200) => { if (r.status !== code) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body as any; };

beforeAll(async () => {
  await resetDb();
  admin = as(await login("admin", "Admin@123"));
  cashier = as(await login("pharmacist", "Pharm@123"));
  stock = as(await login("stockmgr", "Stock@123"));
});

describe("master data and stock", () => {
  it("creates a category, supplier and two drugs with opening stock", async () => {
    const cat = ok(await stock.post("/api/drug-categories", { name: "Analgesics" }));
    supplierId = ok(await stock.post("/api/suppliers", { name: "Hemas", contact_number: "0112000000" })).id;
    const base = { dosage_form: "tablet", unit_price: 10, quantity: 100, low_stock_threshold: 10, reorder_level: 20, is_active: true, category_id: cat.id, supplier_id: supplierId, batch_number: "B1", expiry_date: "2030-01-01" };
    const d = ok(await stock.post("/api/drugs", { ...base, item_code: "DRG-T1", brand_name: "Panadol", generic_name: "Paracetamol" }));
    drugId = d.id;
    expect(d.quantity).toBe(100);
    expect(d.dosage_form).toBe("tablet");
    rxDrugId = ok(await stock.post("/api/drugs", { ...base, item_code: "DRG-T2", brand_name: "Augmentin", generic_name: "Co-amoxiclav", is_prescription_only: true })).id;
    expect(ok(await admin.get(`/api/drugs/${drugId}/batches`))).toHaveLength(1);
  });

  it("rejects a duplicate item code", async () => {
    expect((await stock.post("/api/drugs", { item_code: "DRG-T1", brand_name: "X", generic_name: "Y", dosage_form: "tablet" })).status).toBe(400);
  });

  it("only a manager may change the price, and it is recorded", async () => {
    const d = ok(await admin.get(`/api/drugs/${drugId}`));
    const body = { ...d, unit_price: 12, price_change_reason: "Supplier increase" };
    expect((await stock.patch(`/api/drugs/${drugId}`, body)).status).toBe(403);
    ok(await admin.patch(`/api/drugs/${drugId}`, body));
    const hist = ok(await admin.get(`/api/drugs/${drugId}/price-history`));
    expect(hist[0]).toMatchObject({ old_price: 10, new_price: 12 });
  });
});

describe("POS shift and sales", () => {
  it("refuses a sale before the shift starts", async () => {
    const r = await cashier.post("/api/invoices", { payment_mode: "cash", items: [{ drug_id: drugId, quantity: 1, unit_price: 12, line_total: 12 }], total_amount: 12 });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("no_shift");
  });

  it("starts one shift only", async () => {
    shiftId = ok(await cashier.post("/api/shifts/start", { opening_cash: 5000 })).id;
    expect((await cashier.post("/api/shifts/start", { opening_cash: 1 })).status).toBe(409);
    expect(ok(await cashier.get("/api/shifts/current")).shift.id).toBe(shiftId);
  });

  it("sells FIFO stock and awards loyalty points", async () => {
    customerId = ok(await cashier.post("/api/customers", { name: "Nimal Perera", contact_number: "0771112222", gender: "male" })).id;
    const inv = ok(await cashier.post("/api/invoices", { payment_mode: "cash", customer_id: customerId, subtotal: 240, total_amount: 240,
      items: [{ drug_id: drugId, quantity: 20, unit_price: 12, line_total: 240 }] }));
    invoiceId = inv.id;
    expect(inv.status).toBe("completed");
    expect(inv.items).toHaveLength(1);
    expect(await qty(drugId)).toBe(80);
    expect(ok(await admin.get(`/api/customers/${customerId}`)).loyalty_points).toBe(2);
  });

  it("refuses overselling and prescription drugs without a prescription", async () => {
    expect((await cashier.post("/api/invoices", { payment_mode: "cash", items: [{ drug_id: drugId, quantity: 999, unit_price: 12 }] })).status).toBe(400);
    const r = await cashier.post("/api/invoices", { payment_mode: "cash", customer_id: customerId, items: [{ drug_id: rxDrugId, quantity: 1, unit_price: 10 }] });
    expect(r.status).toBe(400);
    expect(r.body.detail).toMatch(/prescription/i);
    expect(await qty(rxDrugId)).toBe(100);
  });

  it("a sales return goes through approval and restocks", async () => {
    const ret = ok(await cashier.post("/api/sales-returns", { invoice_id: invoiceId, drug_id: drugId, quantity: 2, refund_amount: 24, reason: "patient_refusal" }));
    expect(ret.status).toBe("pending");
    ok(await admin.patch(`/api/sales-returns/${ret.id}/approve`, { approve: true, approved: true }));
    expect(await qty(drugId)).toBe(82);
  });

  it("cancelling a bill puts the stock back", async () => {
    const inv = ok(await cashier.post("/api/invoices", { payment_mode: "card", total_amount: 60, items: [{ drug_id: drugId, quantity: 5, unit_price: 12, line_total: 60 }] }));
    expect(await qty(drugId)).toBe(77);
    const c = ok(await admin.post(`/api/invoices/${inv.id}/cancel`, { reason: "Wrong item" }));
    expect(c.status).toBe("cancelled");
    expect(await qty(drugId)).toBe(82);
    expect((await admin.post(`/api/invoices/${inv.id}/cancel`, { reason: "again" })).status).toBe(400);
  });

  it("ends the shift with the cash totals", async () => {
    const s = ok(await cashier.post(`/api/shifts/${shiftId}/end`, { counted_cash: 5240 }));
    expect(s.closed_at ?? s.ended_at).toBeTruthy();
    expect((await cashier.get("/api/shifts/current")).body.shift).toBeNull();
  });
});

describe("purchasing and adjustments", () => {
  it("a GRN adds a new batch at the new selling price", async () => {
    ok(await stock.post("/api/grn", { supplier_id: supplierId, received_date: "2026-12-01", notes: "test",
      items: [{ drug_id: drugId, quantity_received: 50, unit_cost: 8, batch_number: "B2", expiry_date: "2031-06-01", selling_price: 13 }] }));
    expect(await qty(drugId)).toBe(132);
    expect(ok(await admin.get(`/api/drugs/${drugId}/batches`))).toHaveLength(2);
  });

  it("a stock adjustment changes the batch and is logged as a movement", async () => {
    const b = ok(await admin.get(`/api/drugs/${drugId}/batches`))[0];
    ok(await stock.post("/api/stock-adjustments", { drug_id: drugId, drug_batch_id: b.id, adjustment_type: "decrease", quantity: 2, reason: "Damaged" }));
    expect(await qty(drugId)).toBe(130);
    expect((await stock.post("/api/stock-adjustments", { drug_id: drugId, drug_batch_id: b.id, adjustment_type: "decrease", quantity: 100000, reason: "x" })).status).toBe(400);
    const mv = ok(await admin.get(`/api/stock-movements?drugId=${drugId}`));
    expect(mv.map((m: { movement_type: string }) => m.movement_type)).toEqual(expect.arrayContaining(["sale", "purchase", "adjustment"]));
  });

  it("stock never goes negative in the database", async () => {
    await expect(db("drug_batches").where({ drug_id: drugId }).update({ quantity_remaining: -1 })).rejects.toThrow();
  });
});

describe("reports and audit", () => {
  it("dashboard and reports reflect the activity", async () => {
    ok(await admin.get("/api/reports/dashboard"));
    const sales = ok(await admin.get("/api/reports/sales?from=2026-01-01"));
    expect(JSON.stringify(sales)).toMatch(/240/);
    const listings = ok(await admin.get("/api/reports/listings"));
    expect(listings.length).toBe(24);
    for (const l of listings) ok(await admin.get(`/api/reports/listings/${l.key}?from=2026-01-01&to=2026-12-31${l.key === "bin-card" ? `&drugId=${drugId}` : ""}`));
  });

  it("writes are audited with passwords masked", async () => {
    const logs = ok(await admin.get("/api/audit-logs"));
    const all = JSON.stringify(logs);
    expect(all).toMatch(/invoices/);
    expect(all).not.toMatch(/Cash@1234|Admin@123/);
  });
});
