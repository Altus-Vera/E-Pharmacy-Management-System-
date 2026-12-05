import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { as, db, login, resetDb } from "./helpers.js";
import { config } from "../src/config.js";
import { isEncrypted } from "../src/lib/files.js";
import { dueDate, isChild, latestExtension } from "../src/lib/privacy.js";

type Api = ReturnType<typeof as>;
let admin: Api, cashier: Api, stock: Api, manager: Api;
const PNG = Buffer.from("89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8CFC0F01F0005000201E2B5A8E80000000049454E44AE426082", "hex");
const ok = (r: { status: number; body: unknown }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body as any; };
const ymd = (d: Date) => d.toISOString().slice(0, 10);

beforeAll(async () => {
  await resetDb();
  admin = as(await login("admin", "Admin@123"));
  cashier = as(await login("pharmacist", "Pharm@123"));
  stock = as(await login("stockmgr", "Stock@123"));
  manager = as(await login("manager", "Manager@123"));
});

describe("rules from the Act", () => {
  it("a child is under 16 (s.56)", () => {
    const t = new Date("2026-12-05T00:00:00Z");
    expect(isChild("2011-12-06", t)).toBe(true);
    expect(isChild("2010-12-05", t)).toBe(false);
  });
  it("requests are due in one month, extendable to three (s.17 as amended)", () => {
    expect(dueDate("2026-01-31")).toBe("2026-02-28");
    expect(dueDate("2026-03-10")).toBe("2026-04-10");
    expect(latestExtension("2026-03-10")).toBe("2026-06-10");
  });
});

describe("access control (s.10)", () => {
  it("stock managers cannot read patients, prescriptions, bills or returns", async () => {
    for (const u of ["/api/customers", "/api/prescriptions", "/api/invoices", "/api/sales-returns", "/api/privacy/requests"]) expect((await stock.get(u)).status).toBe(403);
  });
  it("pharmacists cannot open the data protection registers", async () => {
    expect((await cashier.get("/api/privacy/compliance")).status).toBe(403);
    expect((await cashier.get("/api/privacy/notice")).status).toBe(200);
  });
  it("weak staff passwords are refused", async () => {
    const r = await admin.post("/api/users", { name: "W", nic: "199912345678", user_type: "pharmacist", username: "weak", password: "abcdefgh", contact_number: "0770000001" });
    expect(r.status).toBe(400);
    expect((await admin.post("/api/users", { name: "W", nic: "199912345678", user_type: "pharmacist", username: "weak2", password: "12345", contact_number: "0770000001" })).status).toBe(400);
  });
});

describe("collection: notice, consent, children (Sch. V, Sch. III, Sch. II(a))", () => {
  let id: number;
  it("records that the notice was given, and marketing consent, with who and when", async () => {
    const c = ok(await cashier.post("/api/customers", { name: "Kamala Silva", contact_number: "0771234000", clinical_remarks: "Penicillin allergy", privacy_notice_given: true, marketing_consent: true }));
    id = c.id;
    expect(c.privacy_notice_given_at).toBeTruthy();
    expect(c.marketing_consent).toBe(true);
    const consents = ok(await cashier.get(`/api/privacy/customers/${id}/consents`));
    expect(consents.map((x: any) => x.purpose).sort()).toEqual(["marketing", "privacy_notice"]);
    expect(consents[0].recorded_by_user_id).toBeTruthy();
  });
  it("withdrawing marketing consent is recorded as a new entry (s.14)", async () => {
    ok(await cashier.post(`/api/privacy/customers/${id}/consents`, { purpose: "marketing", granted: false }));
    expect(ok(await cashier.get(`/api/customers/${id}`)).marketing_consent).toBe(false);
    expect(ok(await cashier.get(`/api/privacy/customers/${id}/consents`))).toHaveLength(3);
  });
  it("a child cannot be registered without a parent or guardian", async () => {
    const dob = ymd(new Date(Date.now() - 10 * 365 * 86_400_000));
    expect((await cashier.post("/api/customers", { name: "Little One", contact_number: "0770000002", dob })).status).toBe(400);
    ok(await cashier.post("/api/customers", { name: "Little One", contact_number: "0770000002", dob, guardian_name: "Mother", guardian_relationship: "parent", guardian_consent: true }));
  });
  it("the notice contains every Schedule V item (a)-(m)", async () => {
    const n = ok(await cashier.get("/api/privacy/notice"));
    expect(n.lines.map((l: any) => l.item.slice(0, 3))).toEqual(["(a)", "(b)", "(c)", "(d)", "(e)", "(f)", "(g)", "(h)", "(i)", "(j)", "(k)", "(l)", "(m)"]);
  });
  it("viewing a patient is written to the audit log; clinical notes are not copied into it", async () => {
    await cashier.get(`/api/customers/${id}`);
    await new Promise((r) => setTimeout(r, 200));
    const logs = await db("audit_logs").where({ entity_type: "customers" });
    expect(logs.some((l) => l.action.startsWith("READ customer"))).toBe(true);
    expect(JSON.stringify(logs)).not.toMatch(/Penicillin|Kamala/);
  });
});

describe("data subject requests (Part II, s.17, s.19)", () => {
  let cid: number;
  beforeAll(async () => { cid = ok(await cashier.post("/api/customers", { name: "Ruwan Fernando", contact_number: "0779990000", address: "12 Galle Rd" })).id; });

  it("access: exports everything held about the patient", async () => {
    const r = await manager.get(`/api/privacy/customers/${cid}/export`);
    expect(r.status).toBe(200);
    expect(r.headers["content-disposition"]).toMatch(/attachment/);
    expect(r.body.profile.name).toBe("Ruwan Fernando");
    expect(r.body.notice.lines).toHaveLength(13);
  });

  it("a request gets a one-month deadline; an extension must be explained and stay within three months", async () => {
    const r = ok(await manager.post("/api/privacy/requests", { request_type: "rectify", subject_name: "Ruwan Fernando", customer_id: cid, received_on: ymd(new Date()) }));
    expect(r.reference).toMatch(/^DSR-\d{4}-0001$/);
    expect(r.due_on).toBe(dueDate(ymd(new Date())));
    expect((await manager.post(`/api/privacy/requests/${r.id}/extend`, { extended_to: latestExtension(ymd(new Date())) })).status).toBe(400);
    const far = new Date(Date.now() + 200 * 86_400_000);
    expect((await manager.post(`/api/privacy/requests/${r.id}/extend`, { extended_to: ymd(far), extension_reason: "x" })).status).toBe(400);
    const ext = ok(await manager.post(`/api/privacy/requests/${r.id}/extend`, { extended_to: latestExtension(ymd(new Date())), extension_reason: "Records in archive" }));
    expect(ext.status).toBe("Extended");
  });

  it("someone acting for the subject must be named (s.17(5))", async () => {
    expect((await manager.post("/api/privacy/requests", { request_type: "access", subject_name: "A Child", requester_capacity: "parent" })).status).toBe(400);
  });

  it("a refusal needs a s.17(2) ground, reasons, and the appeal right (s.17(1C), s.17(3))", async () => {
    const r = ok(await manager.post("/api/privacy/requests", { request_type: "erase", subject_name: "Ruwan Fernando", customer_id: cid }));
    expect((await manager.post(`/api/privacy/requests/${r.id}/decide`, { status: "Refused" })).status).toBe(400);
    expect((await manager.post(`/api/privacy/requests/${r.id}/decide`, { status: "Refused", refusal_ground: "required_by_law", decision_reason: "NMRA" })).status).toBe(400);
    const d = ok(await manager.post(`/api/privacy/requests/${r.id}/decide`, { status: "Refused", refusal_ground: "required_by_law", decision_reason: "Prescription records must be kept under the NMRA regulations", appeal_right_informed: true }));
    expect(d.status).toBe("Refused");
  });

  it("a granted erasure anonymises the patient and shreds their scans (s.16)", async () => {
    const rx = ok(await cashier.post("/api/prescriptions", { customer_id: cid, issue_date: ymd(new Date()), reproduce_type: "one_time", drug_details_text: "Amoxicillin" }));
    const scanned = ok(await cashier.upload(`/api/prescriptions/${rx.id}/scan`).attach("file", PNG, "rx.png"));
    const file = path.join(config.uploadsDir, scanned.scan_file_path);
    expect(isEncrypted(await fs.readFile(file))).toBe(true);                         // s.10 encrypted at rest
    const img = await cashier.get(`/uploads/${scanned.scan_file_path}`);
    expect(img.status).toBe(200);
    expect(Buffer.compare(img.body, PNG)).toBe(0);                                   // served decrypted to staff
    expect((await stock.get(`/uploads/${scanned.scan_file_path}`)).status).toBe(403);
    const r = ok(await manager.post("/api/privacy/requests", { request_type: "erase", subject_name: "Ruwan Fernando", customer_id: cid }));
    const d = ok(await manager.post(`/api/privacy/requests/${r.id}/decide`, { status: "Granted" }));
    expect(d.action.files_removed).toBe(1);
    const c = ok(await cashier.get(`/api/customers/${cid}`));
    expect(c.name).toBe(`Anonymised #${cid}`);
    expect(c.address).toBeNull();
    await expect(fs.access(file)).rejects.toThrow();
    expect((await cashier.patch(`/api/customers/${cid}`, { name: "Back", contact_number: "1" })).status).toBe(400);
  });
});

describe("cross-border AI reading (s.26 as amended)", () => {
  it("photo mode is blocked until the paid no-retention terms are recorded", async () => {
    const r = await cashier.upload("/api/prescriptions/ocr").field("mode", "photo").field("cross_border_consent", "true").field("pharmacist_approved", "true").attach("files", PNG, "rx.png");
    if (r.status === 503) return;   // no AI key on this machine
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("photo_mode_not_allowed");
  });
  it("private mode (default) reads locally and sends nothing when the photo is unreadable", async () => {
    const r = await cashier.upload("/api/prescriptions/ocr").attach("files", PNG, "rx.png");
    if (r.status === 503) return;
    expect(r.status).toBe(422);
    expect(r.body.code).toBe("private_unreadable");
    expect(Number((await db("ai_transmissions").count({ n: "*" }).first())?.n)).toBe(0);
  }, 60_000);
  it("cannot be switched on generally without naming the instrument", async () => {
    expect((await admin.put("/api/privacy/settings", { ai_cross_border_enabled: true })).status).toBe(400);
    const s = ok(await admin.put("/api/privacy/settings", { ai_cross_border_enabled: true, ai_cross_border_instrument: "Google Cloud DPA + SCCs ref. 123" }));
    expect(s.ai_cross_border_enabled).toBe(true);
    expect(s.notice_version).toBe(2);                                                  // notice changed → new version
    ok(await admin.put("/api/privacy/settings", { ai_cross_border_enabled: false }));
  });
  it("only an administrator changes the settings", async () => {
    expect((await manager.put("/api/privacy/settings", { dpo_name: "X" })).status).toBe(403);
  });
});

describe("registers and the compliance check", () => {
  it("records breaches, complaints, training, processors and DPIAs", async () => {
    const b = ok(await manager.post("/api/privacy/breaches", { detected_at: new Date().toISOString(), description: "Lost USB backup", severity: "High" }));
    expect(b.reference).toMatch(/^BR-/);
    ok(await manager.post("/api/privacy/complaints", { received_on: ymd(new Date()), complainant: "A patient", details: "Called about marketing SMS" }));
    ok(await manager.post("/api/privacy/training", { user_id: 1, topic: "PDPA awareness", completed_on: ymd(new Date()), confidentiality_signed: true }));
    expect(ok(await manager.get("/api/privacy/processors")).length).toBeGreaterThanOrEqual(2);
    expect(ok(await manager.get("/api/privacy/activities")).length).toBe(6);
    expect((await manager.post("/api/privacy/breaches", { description: "no date" })).status).toBe(400);
  });
  it("flags what is missing, section by section", async () => {
    const c = ok(await manager.get("/api/privacy/compliance"));
    const by = (s: string) => c.checks.filter((x: any) => x.section === s);
    expect(by("s.20")[0].status).toBe("fail");                 // no DPO yet
    expect(by("s.23")[0].status).toBe("fail");                 // the high breach above is not notified
    expect(by("s.10").find((x: any) => /rest/.test(x.title)).status).toBe("pass");
    ok(await admin.put("/api/privacy/settings", { dpo_name: "Nimali Perera", dpo_email: "dpo@example.lk", dpo_reported_to_authority_on: ymd(new Date()) }));
    const b = (await manager.get("/api/privacy/breaches")).body[0];
    ok(await manager.patch(`/api/privacy/breaches/${b.id}`, { authority_notified_at: new Date().toISOString(), status: "Closed" }));
    const c2 = ok(await manager.get("/api/privacy/compliance"));
    expect(c2.checks.find((x: any) => x.section === "s.20").status).toBe("pass");
    expect(c2.checks.find((x: any) => x.section === "s.23").status).toBe("pass");
  });
  it("backups are encrypted at rest", async () => {
    const r = ok(await admin.post("/api/admin/backup"));
    expect(r.encrypted).toBe(true);
    expect(isEncrypted(await fs.readFile(path.join(config.backupDir, r.file)))).toBe(true);
  });
});

describe("gap fixes: existing patients, staff declaration, breach timing", () => {
  it("a partial patient update keeps the other fields and records the notice", async () => {
    const c = ok(await cashier.post("/api/customers", { name: "Old Patient", contact_number: "0771112222", address: "Kandy" }));
    const u = ok(await cashier.patch(`/api/customers/${c.id}`, { privacy_notice_given: true }));
    expect(u.name).toBe("Old Patient");
    expect(u.address).toBe("Kandy");
    expect(u.privacy_notice_given_at).toBeTruthy();
  });
  it("a child cannot have the guardian removed by a partial update", async () => {
    const dob = ymd(new Date(Date.now() - 5 * 365 * 86_400_000));
    const c = ok(await cashier.post("/api/customers", { name: "Small Child", contact_number: "0773334444", dob, guardian_name: "Mother", privacy_notice_given: true }));
    const r = await cashier.patch(`/api/customers/${c.id}`, { guardian_name: "" });
    expect(r.status).toBe(400);
  });
  it("staff sign the confidentiality declaration themselves, once a year", async () => {
    const before = ok(await stock.get("/api/privacy/my-declaration"));
    expect(before.due).toBe(true);
    expect((await stock.post("/api/privacy/my-declaration", {})).status).toBe(400);
    ok(await stock.post("/api/privacy/my-declaration", { agree: true }));
    expect(ok(await stock.get("/api/privacy/my-declaration")).due).toBe(false);
  });
  it("the compliance check flags a breach not notified within 72 hours", async () => {
    ok(await manager.post("/api/privacy/breaches", { detected_at: new Date(Date.now() - 4 * 86_400_000).toISOString(), description: "Lost tablet", severity: "High" }));
    const chk = ok(await manager.get("/api/privacy/compliance")).checks.find((x: any) => x.title.includes("72 hours"));
    expect(chk.status).toBe("fail");
  });
});
