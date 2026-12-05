import { beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { app, as, db, login, resetDb } from "./helpers.js";
import { config } from "../src/config.js";
import { isEncrypted } from "../src/lib/files.js";
import { parseWebhook } from "../src/lib/whatsapp.js";

type Api = ReturnType<typeof as>;
let cashier: Api, stock: Api, manager: Api;
const PNG = Buffer.from("89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8CFC0F01F0005000201E2B5A8E80000000049454E44AE426082", "hex");
const sign = (raw: string, secret = "test-app-secret") => "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
const textHook = (id: string, from: string, body: string) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: {
  metadata: { phone_number_id: "x" }, contacts: [{ wa_id: from, profile: { name: "Nimali" } }], messages: [{ id, from, timestamp: "1", type: "text", text: { body } }] } }] }] });
const post = (raw: string, sig = sign(raw)) => request(app).post("/api/whatsapp/webhook").set("Content-Type", "application/json").set("X-Hub-Signature-256", sig).send(raw);

beforeAll(async () => {
  await resetDb();
  cashier = as(await login("pharmacist", "Pharm@123"));
  stock = as(await login("stockmgr", "Stock@123"));
  manager = as(await login("manager", "Manager@123"));
});

describe("webhook security", () => {
  it("answers Meta's verification only with the right token", async () => {
    const ok = await request(app).get("/api/whatsapp/webhook").query({ "hub.mode": "subscribe", "hub.verify_token": "test-verify-token", "hub.challenge": "12345" });
    expect(ok.status).toBe(200); expect(ok.text).toBe("12345");
    expect((await request(app).get("/api/whatsapp/webhook").query({ "hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "1" })).status).toBe(403);
  });
  it("rejects unsigned or wrongly signed calls", async () => {
    const raw = textHook("wamid.bad", "94770000000", "hello");
    expect((await post(raw, "sha256=00")).status).toBe(401);
    expect((await post(raw, sign(raw, "other-secret"))).status).toBe(401);
    expect(await db("whatsapp_messages").where({ wa_message_id: "wamid.bad" }).first()).toBeUndefined();
  });
});

describe("receiving prescriptions", () => {
  it("stores a signed message once, links the patient by phone, groups messages, and acknowledges with the privacy notice", async () => {
    const c = (await cashier.post("/api/customers", { name: "Nimali Perera", contact_number: "077 555 1234", privacy_notice_given: true })).body;
    const raw = textHook("wamid.1", "94775551234", "for my mother, 3 days");
    expect((await post(raw)).status).toBe(200);
    expect((await post(raw)).status).toBe(200);                                    // Meta retry: ignored
    await new Promise((r) => setTimeout(r, 200));
    await post(textHook("wamid.2", "94775551234", "and the second page"));
    await new Promise((r) => setTimeout(r, 200));
    const items = await db("whatsapp_inbox").where({ from_phone: "94775551234" });
    expect(items).toHaveLength(1);
    expect(items[0].customer_id).toBe(c.id);
    const ins = await db("whatsapp_messages").where({ inbox_id: items[0].id, direction: "in" });
    expect(ins).toHaveLength(2);
    const acks = await db("whatsapp_messages").where({ inbox_id: items[0].id, direction: "out" });
    expect(acks).toHaveLength(1);                                                   // acknowledged once
    expect(acks[0].body).toMatch(/Privacy/);
    expect(acks[0].send_status).toMatch(/not sent/);                                // no Meta token in tests: nothing leaves
  });
  it("test mode: a simulated photo is stored encrypted and shown to pharmacists only", async () => {
    const r = await cashier.upload("/api/whatsapp/simulate").field("from", "0711112222").field("text", "Rx please").attach("files", PNG, "rx.png");
    expect(r.status).toBe(200);
    const inbox = (await cashier.get("/api/whatsapp/inbox")).body;
    const it = inbox.find((x: any) => x.id === r.body.inbox_id);
    expect(it.media).toHaveLength(1); expect(it.texts).toContain("Rx please");
    const file = (await db("whatsapp_messages").where({ id: it.media[0].message_id }).first()).file;
    expect(isEncrypted(await fs.readFile(path.join(config.uploadsDir, "whatsapp", file)))).toBe(true);
    const img = await cashier.get(`/api/whatsapp/inbox/${it.id}/media/${it.media[0].message_id}`).buffer(true).parse((res, cb) => { const d: Buffer[] = []; res.on("data", (x: Buffer) => d.push(x)); res.on("end", () => cb(null, Buffer.concat(d))); });
    expect(Buffer.compare(img.body, PNG)).toBe(0);
    expect((await stock.get("/api/whatsapp/inbox")).status).toBe(403);
    expect((await cashier.get("/api/whatsapp/inbox/count")).body.new).toBeGreaterThan(0);
  });
  it("replies are recorded; status can be updated", async () => {
    const it = (await cashier.get("/api/whatsapp/inbox")).body[0];
    expect((await cashier.post(`/api/whatsapp/inbox/${it.id}/reply`, { text: "Ready to collect" })).status).toBe(200);
    expect((await cashier.post(`/api/whatsapp/inbox/${it.id}/status`, { status: "Done" })).status).toBe(200);
  });
  it("STOP deletes everything that sender sent (files shredded, text removed)", async () => {
    await cashier.upload("/api/whatsapp/simulate").field("from", "0723334444").attach("files", PNG, "rx.png");
    await cashier.upload("/api/whatsapp/simulate").field("from", "0723334444").field("text", "STOP");
    const items = await db("whatsapp_inbox").where({ from_phone: "0723334444" });
    expect(items.every((i: any) => i.status === "Deleted" && i.deleted_at)).toBe(true);
    const msgs = await db("whatsapp_messages").whereIn("inbox_id", items.map((i: any) => i.id));
    expect(msgs.every((m: any) => m.file === null && m.body === null)).toBe(true);
  });
  it("Meta was added to the processors register", async () => {
    expect((await manager.get("/api/privacy/processors")).body.some((p: any) => /WhatsApp/.test(p.name))).toBe(true);
  });
});

describe("webhook parsing", () => {
  it("reads text, image and document messages, ignores status callbacks", () => {
    const body = { entry: [{ changes: [
      { field: "messages", value: { contacts: [{ wa_id: "9477", profile: { name: "A" } }], messages: [
        { id: "1", from: "9477", type: "image", image: { id: "M1", mime_type: "image/jpeg", caption: "rx" } },
        { id: "2", from: "9477", type: "document", document: { id: "M2", mime_type: "application/pdf" } },
        { id: "3", from: "9477", type: "audio", audio: { id: "M3" } }] } },
      { field: "messages", value: { statuses: [{ id: "x", status: "read" }] } }] }] };
    const m = parseWebhook(body);
    expect(m.map((x) => x.kind)).toEqual(["image", "document", "other"]);
    expect(m[0]).toMatchObject({ profileName: "A", text: "rx", media: { id: "M1" } });
  });
});
