import { beforeAll, describe, expect, it } from "vitest";
import { as, login, resetDb } from "./helpers.js";

type Api = ReturnType<typeof as>;
let admin: Api, cashier: Api, cookie: string, invoiceId: number;
// smallest valid PNG (1×1)
const PNG = Buffer.from("89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8CFC0F01F0005000201E2B5A8E80000000049454E44AE426082", "hex");
const ok = (r: { status: number; body: unknown }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body as any; };

beforeAll(async () => {
  await resetDb();
  admin = as(await login("admin", "Admin@123"));
  cookie = await login("pharmacist", "Pharm@123");
  cashier = as(cookie);
  const d = ok(await admin.post("/api/drugs", { item_code: "F1", brand_name: "Piriton", generic_name: "Chlorphenamine", dosage_form: "tablet", unit_price: 5, quantity: 50, is_active: true, expiry_date: "2030-01-01" }));
  ok(await cashier.post("/api/shifts/start", { opening_cash: 0 }));
  invoiceId = ok(await cashier.post("/api/invoices", { payment_mode: "cash", total_amount: 5, items: [{ drug_id: d.id, quantity: 1, unit_price: 5, line_total: 5 }] })).id;
});

describe("prescription copy on a bill", () => {
  it("rejects a file that is not really an image", async () => {
    const r = await cashier.upload(`/api/invoices/${invoiceId}/rx-copy`).attach("files", Buffer.from("<script>alert(1)</script>"), "fake.png");
    expect(r.status).toBe(400);
  });

  it("stores pages, queues them for the day and serves them back", async () => {
    const r = ok(await cashier.upload(`/api/invoices/${invoiceId}/rx-copy`).field("note", "Dr letter").attach("files", PNG, "rx.png"));
    expect(r.queue_number).toBe(1);
    expect(r.files).toEqual([{ index: 0, kind: "image" }]);
    const more = ok(await cashier.upload(`/api/invoices/${invoiceId}/rx-copy`).attach("files", PNG, "rx2.png"));
    expect(more.files).toHaveLength(2);
    const img = await cashier.get(`/api/bill-rx/${r.id}/files/1`);
    expect(img.status).toBe(200);
    expect(img.headers["content-type"]).toMatch(/image\/png/);
    expect((await cashier.get(`/api/bill-rx/${r.id}/files/5`)).status).toBe(404);
    expect(ok(await cashier.get(`/api/invoices/${invoiceId}/rx-copy`)).rx_copy.id).toBe(r.id);
  });

  it("stock managers cannot see the queue", async () => {
    expect((await as(await login("stockmgr", "Stock@123")).get("/api/bill-rx")).status).toBe(403);
  });
});

describe("AI scanning", () => {
  it("reports its status", async () => {
    const s = ok(await cashier.get("/api/prescriptions/ocr/status"));
    expect(s).toHaveProperty("enabled");
    expect((await cashier.get("/api/grn/ocr/status")).status).toBe(403);
    ok(await as(await login("stockmgr", "Stock@123")).get("/api/grn/ocr/status"));
  });
  it("rejects a non-image before calling the AI", async () => {
    expect((await cashier.upload("/api/prescriptions/ocr").field("cross_border_consent", "true").attach("files", Buffer.from("hello"), "x.jpg")).status).toBe(400);
  });
});

describe("backup", () => {
  it("only an admin can back up, and the file appears in the list", async () => {
    expect((await cashier.post("/api/admin/backup")).status).toBe(403);
    const b = ok(await admin.post("/api/admin/backup"));
    const list = ok(await admin.get("/api/admin/backups"));
    expect(JSON.stringify(list)).toContain(String(b.file_name ?? b.fileName ?? b.name ?? b.file ?? "").split(/[\/]/).pop());
  });
});
