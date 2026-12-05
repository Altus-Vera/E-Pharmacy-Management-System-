import { beforeAll, describe, expect, it } from "vitest";
import { as, db, login, resetDb } from "./helpers.js";
import { deidentify, leftoverIdentifiers } from "../src/ocr/deidentify.js";
import { stripMetadata } from "../src/ocr/stripMetadata.js";
import { aiContext, assertAllowedHost, recordTransmission, verifyLedger } from "../src/lib/aiLedger.js";
import { photoModeProblem } from "../src/routes/ocr.js";
import { call } from "../src/ocr/vision.js";

type Api = ReturnType<typeof as>;
let admin: Api, manager: Api, cashier: Api;
beforeAll(async () => {
  await resetDb();
  admin = as(await login("admin", "Admin@123"));
  manager = as(await login("manager", "Manager@123"));
  cashier = as(await login("pharmacist", "Pharm@123"));
});

describe("private mode: identity removal before anything is sent", () => {
  const rx = [
    "Dr. Nimal Perera MBBS",
    "SLMC Reg No 12345",
    "Name: Mrs Kamala Silva",
    "ame: Wrs K Silva 12/11/2026",            // OCR garble of the line above: no pattern catches it, the allow-list must
    "Address: 12 Galle Road, Colombo 03",
    "Tel 077 123 4567  NIC 199012345678",
    "kamala@example.com",
    "Rx",
    "Amoxil 500mg 1 tds x 5/7",
    "Amlodipine 5mg 1-0-1 1/52",
  ].join("\n");
  const d = deidentify(rx, { drugWords: ["amoxil", "amlodipine"], patientName: "Kamala Silva", patientPhone: "0771234567" });
  it("removes names, doctor, registration, address, phone, NIC and email", () => {
    for (const leak of ["Nimal", "Perera", "12345", "Kamala", "Silva", "Galle", "077", "199012345678", "example.com", "Wrs"]) expect(d.text).not.toContain(leak);
    expect(leftoverIdentifiers(d.text)).toEqual([]);
  });
  it("keeps every medicine line intact", () => {
    expect(d.text).toContain("Amoxil 500mg 1 tds x 5/7");
    expect(d.text).toContain("Amlodipine 5mg 1-0-1 1/52");
  });
  it("keeps what it removed on our side, to put back locally", () => {
    expect(d.found.doctor).toMatch(/Nimal/);
    expect(d.redactions.LINE).toBeGreaterThan(0);
  });
  it("refuses to send a photo or leftover identifier in private mode", async () => {
    const ctx = { userId: null, username: null, purpose: "prescription" as const, mode: "private" as const, basis: null };
    await expect(aiContext.run(ctx, () => call("s", [{ bytes: Buffer.from("x"), type: "image/png" }], "ask", {}, {}, "prescription"))).rejects.toThrow(/refused to send a photo/);
    await expect(aiContext.run(ctx, () => call("s", [], "Amoxil 500mg call 0771234567", {}, {}, "prescription"))).rejects.toThrow(/possible phone/);
  });
});

describe("photo metadata stripping", () => {
  it("removes EXIF (APP1) from JPEG and text chunks from PNG", () => {
    const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0x00, 0x0b]), Buffer.from("Exif\0\0GPS")]);
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]), exif, Buffer.from([0xff, 0xda, 0x00, 0x02, 1, 2, 3, 0xff, 0xd9])]);
    const out = stripMetadata(jpg, "image/jpeg");
    expect(out.includes(Buffer.from("GPS"))).toBe(false);
    expect(out.subarray(-3)).toEqual(Buffer.from([3, 0xff, 0xd9]));
    const chunk = (type: string, data: Buffer) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, "ascii"); data.copy(b, 8); return b; };
    const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", Buffer.alloc(13)), chunk("tEXt", Buffer.from("Author\0Kamala")), chunk("IEND", Buffer.alloc(0))]);
    expect(stripMetadata(png, "image/png").includes(Buffer.from("Kamala"))).toBe(false);
  });
});

describe("egress allow-list", () => {
  it("only HTTPS to the approved AI hosts", () => {
    expect(() => assertAllowedHost("https://generativelanguage.googleapis.com/v1beta/x")).not.toThrow();
    expect(() => assertAllowedHost("http://generativelanguage.googleapis.com/x")).toThrow();
    expect(() => assertAllowedHost("https://evil.example.com/x")).toThrow();
  });
});

describe("tamper-evident AI ledger", () => {
  it("chains entries, and detects a changed or deleted entry", async () => {
    const ctx = { userId: 1, username: "admin", purpose: "prescription" as const, mode: "private" as const, basis: "test", redactions: { PATIENT: 1 }, ids: [] as number[] };
    for (let i = 0; i < 3; i++) await aiContext.run(ctx, () => recordTransmission({ provider: "gemini", model: "m", endpoint: "https://generativelanguage.googleapis.com/x", payload: `p${i}`, imageCount: 0, sentText: `Amoxil ${i}`, outcome: "ok", response: "{}" }));
    expect(ctx.ids).toHaveLength(3);
    expect((await verifyLedger()).ok).toBe(true);
    await db("ai_transmissions").where({ id: ctx.ids[1] }).update({ sent_text: "something else" });
    const bad = await verifyLedger();
    expect(bad.ok).toBe(false); expect(bad.broken_at).toBe(ctx.ids[1]);
    await db("ai_transmissions").where({ id: ctx.ids[1] }).delete();
    expect((await verifyLedger()).broken_at).toBe(ctx.ids[2]);
    await db("ai_transmissions").delete();
  });
  it("managers can read and verify it; pharmacists cannot", async () => {
    expect((await manager.get("/api/privacy/ai-ledger")).status).toBe(200);
    expect((await manager.get("/api/privacy/ai-ledger/verify")).body.ok).toBe(true);
    expect((await cashier.get("/api/privacy/ai-ledger")).status).toBe(403);
  });
});

describe("photo mode gates (s.26)", () => {
  const terms = { ai_provider_zdr_confirmed: true, ai_provider_terms_reference: "Vertex AI, ZDR on" };
  it("needs paid no-retention terms, pharmacist approval, and an instrument or consent", () => {
    expect(photoModeProblem({}, true, true)?.code).toBe("photo_mode_not_allowed");
    expect(photoModeProblem(terms, true, false)?.code).toBe("pharmacist_approval_required");
    expect(photoModeProblem(terms, false, true)?.code).toBe("cross_border_consent_required");
    expect(photoModeProblem(terms, true, true)).toBeNull();
    expect(photoModeProblem({ ...terms, ai_cross_border_enabled: true, ai_cross_border_instrument: "SCC" }, false, true)).toBeNull();
  });
  it("the terms cannot be confirmed without a reference", async () => {
    expect((await admin.put("/api/privacy/settings", { ai_provider_zdr_confirmed: true })).status).toBe(400);
  });
});
