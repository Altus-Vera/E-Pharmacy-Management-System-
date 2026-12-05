import { describe, expect, it } from "vitest";
import { normGeneric, normStrength, sameMedicine } from "../src/ocr/readers.js";

const D = (id: number, brand: string, generic: string, strength: string, form = "Tablet", quantity = 50) =>
  ({ id, brand_name: brand, generic_name: generic, strength, dosage_form: form, quantity });
const catalogue = [
  D(1, "Rosuvas", "Rosuvastatin Calcium", "10 mg"),
  D(2, "Crestor", "Rosuvastatin", "10mg"),
  D(3, "Crestor", "Rosuvastatin", "20mg"),                     // other strength
  D(4, "Rozat", "Rosuvastatin", "10mg", "Tablet", 0),           // out of stock
  D(5, "Atorva", "Atorvastatin", "10mg"),                       // other medicine
  D(6, "Amoxil", "Amoxicillin", "500mg", "Capsule"),
  D(7, "Augmentin", "Amoxicillin + Clavulanate", "625mg"),      // combination
  D(8, "Rosuvastatin Syrup", "Rosuvastatin", "10mg", "Syrup"),  // other form
];

describe("same medicine, other brand", () => {
  it("normalises salts and strengths", () => {
    expect(normGeneric("Rosuvastatin Calcium")).toBe(normGeneric("rosuvastatin"));
    expect(normGeneric("Amoxicillin + Clavulanate")).not.toBe(normGeneric("Amoxicillin"));
    expect(normStrength("10.0 MG")).toBe(normStrength("10mg"));
  });
  it("suggests only the same generic, strength and form, in stock", () => {
    const r = sameMedicine("rosuvastatin", "10mg", "Tablet", catalogue as any, null).map((x) => x.drug_id);
    expect(r.sort()).toEqual([1, 2]);
  });
  it("never suggests another medicine, strength, a combination, or an empty shelf", () => {
    const ids = sameMedicine("rosuvastatin", "10mg", "Tablet", catalogue as any, null).map((x) => x.drug_id);
    for (const bad of [3, 4, 5, 7, 8]) expect(ids).not.toContain(bad);
    expect(sameMedicine("amoxicillin", "500mg", "Capsule", catalogue as any, 6)).toEqual([]);   // only itself
    expect(sameMedicine(null, "10mg", null, catalogue as any, null)).toEqual([]);              // unknown generic: suggest nothing
  });
});

import { as, login, resetDb } from "./helpers.js";
describe("drug manufacturer", () => {
  it("is saved, returned, searchable, and kept when a save does not send it", async () => {
    await resetDb();
    const admin = as(await login("admin", "Admin@123"));
    const base = { item_code: "M1", brand_name: "Rosuvas", generic_name: "Rosuvastatin", strength: "10mg", dosage_form: "tablet", unit_price: 20, quantity: 10, is_active: true, expiry_date: "2030-01-01" };
    const d = (await admin.post("/api/drugs", { ...base, manufacturer: "Hemas Pharmaceuticals" })).body;
    expect(d.manufacturer).toBe("Hemas Pharmaceuticals");
    expect((await admin.get("/api/drugs?search=hemas")).body.map((x: any) => x.id)).toContain(d.id);
    const u = (await admin.patch(`/api/drugs/${d.id}`, { ...base, brand_name: "Rosuvas 10" }));
    expect(u.status).toBe(200);
    expect((await admin.get(`/api/drugs/${d.id}`)).body.manufacturer).toBe("Hemas Pharmaceuticals");
  });
});
