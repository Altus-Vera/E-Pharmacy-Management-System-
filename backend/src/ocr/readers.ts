import { db } from "../db/knex.js";
import { call, D, I, model, nullable, S, similarity, typeOrNull, type Image } from "./vision.js";

type CatDrug = { id: number; brand_name: string; generic_name: string; strength: string | null; dosage_form: string; quantity: number; pack_size?: number | null; manufacturer?: string | null };
type Match = { drug_id: number; brand_name: string; generic_name: string | null; strength: string | null; dosage_form: string | null; quantity: number; score: number };

/** Model pick + its alternatives + our own fuzzy search, de-duplicated and scored. */
function matchesFor(l: any, nameKey: string, drugs: CatDrug[], byId: Map<number, CatDrug>): { matches: Match[]; matched: number | null } {
  const query = `${S(l, nameKey) ?? ""} ${S(l, "strength") ?? ""}`.trim();
  const score = (d: CatDrug) => similarity(query, `${d.brand_name} ${d.strength ?? ""}`, `${d.generic_name} ${d.strength ?? ""}`);
  const ids: number[] = [];
  const cid = I(l, "catalogue_id");
  if (cid !== null && byId.has(cid)) ids.push(cid);
  if (Array.isArray(l.alternative_ids)) for (const a of l.alternative_ids) if (typeof a === "number" && byId.has(a)) ids.push(a);
  if (query) ids.push(...drugs.map((d) => ({ id: d.id, s: score(d) })).filter((x) => x.s >= 0.45).sort((a, b) => b.s - a.s).slice(0, 4).map((x) => x.id));
  const matches = [...new Set(ids)].slice(0, 6).map((id) => { const d = byId.get(id)!;
    return { drug_id: d.id, brand_name: d.brand_name, generic_name: d.generic_name, strength: d.strength, dosage_form: d.dosage_form, quantity: d.quantity, score: Math.round(score(d) * 100) / 100 }; });
  return { matches, matched: cid !== null && byId.has(cid) ? cid : null };
}

// ── same medicine, other brand ──
const SALTS = new Set(["hydrochloride", "hcl", "sodium", "potassium", "maleate", "besylate", "besilate", "mesylate", "mesilate", "succinate", "tartrate",
  "sulphate", "sulfate", "citrate", "phosphate", "fumarate", "acetate", "bromide", "dihydrate", "monohydrate", "trihydrate", "anhydrous", "calcium", "magnesium"]);
/** "Rosuvastatin Calcium" -> "rosuvastatin"; combinations stay combinations ("amoxicillin clavulanate" is not "amoxicillin"). */
export function normGeneric(g: string | null | undefined): string {
  const words = (g ?? "").toLowerCase().replace(/[^a-z+ ]+/g, " ").split(/[\s+]+/).filter(Boolean);
  const core = words.filter((w, i) => i === 0 || !SALTS.has(w));
  return core.sort().join(" ");
}
/** "10 mg" / "10mg" / "10.0 MG" -> "10mg" */
export const normStrength = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, "").replace(/(\d)\.0+(?=[a-z%])/g, "$1");
const FORM_GROUP: Record<string, string> = { tablet: "oral-solid", tab: "oral-solid", capsule: "oral-solid", cap: "oral-solid" };
const formKey = (f: string | null | undefined) => { const k = (f ?? "").toLowerCase().trim(); return FORM_GROUP[k] ?? FORM_GROUP[k.replace(/s$/, "")] ?? k; };

/**
 * Only products that are the SAME medicine as the one written: same generic (salt names ignored), same strength, same form,
 * and in stock. Nothing else is ever suggested.
 */
export function sameMedicine(generic: string | null, strength: string | null, form: string | null, drugs: CatDrug[], excludeId: number | null) {
  const g = normGeneric(generic), st = normStrength(strength);
  if (!g || !st) return [];
  return drugs.filter((d) => d.id !== excludeId && d.quantity > 0 && normGeneric(d.generic_name) === g && normStrength(d.strength) === st
    && (!form || !d.dosage_form || formKey(form) === formKey(d.dosage_form)))
    .map((d) => ({ drug_id: d.id, brand_name: d.brand_name, manufacturer: d.manufacturer ?? null, generic_name: d.generic_name, strength: d.strength, dosage_form: d.dosage_form, quantity: d.quantity }));
}

// ── prescription reader (Drop & Pick) ──
const rxLine = { raw_text: { type: "string" }, drug_name: 0, generic_name: 0, strength: 0, form: 0, catalogue_id: 1, alternative_ids: { type: "array", items: { type: "integer" } },
  dose: 2, frequency_code: 0, frequency_text: 0, days: 1, quantity: 1, confidence: { type: "string", enum: ["high", "medium", "low"] }, note: 0 };
const KINDS = ["string", "integer", "number"];
const build = (fields: Record<string, any>, mk: (t: string) => object) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === "number" ? mk(KINDS[v]) : v]));
const RX_CLAUDE = { type: "object", additionalProperties: false, required: ["patient_name", "doctor_name", "rx_date", "notes", "lines"],
  properties: { patient_name: typeOrNull("string"), doctor_name: typeOrNull("string"), rx_date: typeOrNull("string"), notes: typeOrNull("string"),
    lines: { type: "array", items: { type: "object", additionalProperties: false, required: Object.keys(rxLine), properties: build(rxLine, typeOrNull) } } } };
const RX_GEMINI = { type: "object", required: ["lines"], propertyOrdering: ["patient_name", "doctor_name", "rx_date", "notes", "lines"],
  properties: { patient_name: nullable("string"), doctor_name: nullable("string"), rx_date: nullable("string"), notes: nullable("string"),
    lines: { type: "array", items: { type: "object", required: ["raw_text", "drug_name", "catalogue_id", "alternative_ids", "dose", "frequency_code", "days", "confidence"],
      properties: build(rxLine, nullable), propertyOrdering: Object.keys(rxLine) } } } };

/** input.images = photo mode; input.text = private mode (local OCR text with personal details replaced by tokens). */
export async function readPrescription(input: { images: Image[] } | { text: string }, hint: string | null) {
  const isText = "text" in input;
  const drugs = (await db("drugs").where({ is_active: true }).orderBy("brand_name").select("id", "brand_name", "generic_name", "strength", "dosage_form", "quantity", "manufacturer")) as CatDrug[];
  const freqs = await db("frequency_codes").where({ is_active: true }).orderBy("sort_order");
  const catalogue = drugs.map((d) => `${d.id} | ${d.brand_name} | ${d.generic_name} | ${d.strength ?? ""} | ${d.dosage_form}`).join("\n");
  const codes = freqs.map((f) => `${f.code} = ${f.description}`).join("\n");
  const intro = isText
    ? `You read doctor's prescriptions for a pharmacy in Sri Lanka. You receive TEXT produced by optical character recognition (OCR) on our own server,
not the photo. Expect OCR mistakes (l/1, O/0, rn/m, broken words): resolve them using the catalogue and medical knowledge, and lower confidence when you do.
Personal details were removed before the text was sent and replaced with tokens such as [PATIENT], [DOCTOR], [PHONE], [ADDRESS], [NIC], [DOB], [REG], [NUMBER].
Never try to guess what a token stood for; return null for patient_name and doctor_name.`
    : `You read photographed doctor's prescriptions for a pharmacy in Sri Lanka. They are often handwritten and hard to read,
and may be photos forwarded through WhatsApp (compressed, tilted, partly cropped, with a description photo alongside).`;
  const system = `${intro}
Extract every medicine line. A wrong medicine is dangerous, so be honest about uncertainty:
- confidence "high" only when the drug name, strength and directions are all clearly legible;
  "medium" when you resolved some handwriting from context; "low" when you are guessing.
- note is read by a pharmacist: plain words, and never mention catalogue ids or other internal numbers.
- Never invent a line that is not on the prescription. If a word is unreadable, keep it in raw_text and say so in note.
- generic_name: the generic (active ingredient) name of the drug as written, e.g. "Ropama" -> "rosuvastatin", "Augmentin" -> "amoxicillin clavulanate". null if unsure.
- catalogue_id: the id from the store catalogue below that best matches the written drug and strength, or null if none fits.
  alternative_ids: up to 4 other plausible catalogue ids (look-alike names, other strengths) when you are not certain.
  Prefer the written strength; flag a strength mismatch in note.
- frequency_code: one of the store dose codes below (map "1-0-1", "bd", "2x daily", "nocte" etc.), else null and put the words in frequency_text.
- dose is the amount per intake (tablets, ml ...). days is the course length; quantity only if a total is written (e.g. "x 30", "1 card").
- Common shorthand: OD/BD/TDS/QDS/nocte/mane/SOS/PRN, "1/7"=1 day, "1/52"=1 week (7 days), "1/12"=1 month (30 days).
- patient_name, doctor_name, rx_date (YYYY-MM-DD if legible) and notes (allergies, "substitution not allowed" etc.) when present.

STORE DOSE CODES:
${codes}

STORE CATALOGUE (id | brand | generic | strength | form):
${catalogue}`;
  const note = hint?.trim() ? `\nNote from the cashier (WhatsApp message text): ${hint}` : "";
  const ask = isText ? `Read this prescription text.${note}\n\nOCR TEXT:\n${input.text}` : `Read this prescription.${note}`;
  const r = JSON.parse(await call(system, isText ? [] : input.images, ask, RX_CLAUDE, RX_GEMINI, "prescription"));
  const byId = new Map(drugs.map((d) => [d.id, d]));
  const codesSet = new Set(freqs.map((f) => f.code));
  const lines = (Array.isArray(r.lines) ? r.lines : []).map((l: any, i: number) => {
    const { matches, matched } = matchesFor(l, "drug_name", drugs, byId);
    let freq = S(l, "frequency_code")?.toUpperCase() ?? null;
    if (freq && !codesSet.has(freq)) freq = null;
    const m = matched !== null ? byId.get(matched)! : null;
    const written = S(l, "drug_name");
    // the generic of what was written: the model's answer, else the matched product's generic when the brand itself matched
    const generic = S(l, "generic_name") ?? (m && written && similarity(written, m.brand_name) >= 0.75 ? m.generic_name : null);
    const strength = S(l, "strength") ?? m?.strength ?? null;
    const writtenBrandMatched = !!(m && written && similarity(written, m.brand_name) >= 0.75);
    const sameAsWritten = !!(m && generic && normGeneric(m.generic_name) === normGeneric(generic) && normStrength(m.strength) === normStrength(strength));
    return { line_no: i + 1, raw_text: S(l, "raw_text") ?? "", drug_name: written, generic_name: generic, strength: S(l, "strength"), form: S(l, "form"), dose: D(l, "dose"),
      frequency_code: freq, frequency_text: S(l, "frequency_text"), days: I(l, "days"), quantity: I(l, "quantity"),
      confidence: matched === null ? "low" : S(l, "confidence") ?? "low", note: S(l, "note"), matched_drug_id: matched, matches,
      // the written brand is not stocked, but the chosen product is the same medicine from another company
      brand_substituted: !!(m && !writtenBrandMatched && sameAsWritten),
      equivalents: sameMedicine(generic, strength, S(l, "form") ?? m?.dosage_form ?? null, drugs, matched) };
  });
  const warnings: string[] = [];
  if (!lines.length) warnings.push("No medicine lines were found. Check the photo is the prescription and is not cropped.");
  if (lines.some((x: any) => x.matched_drug_id === null)) warnings.push("Some lines did not match a product in stock — choose one or remove the line.");
  return { patient_name: S(r, "patient_name"), doctor_name: S(r, "doctor_name"), rx_date: S(r, "rx_date"), notes: S(r, "notes"), lines, warnings, model: model() };
}

// ── supplier invoice reader (Auto GRN) ──
const invLine = { raw_text: { type: "string" }, product_name: 0, strength: 0, pack_size: 0, catalogue_id: 1, alternative_ids: { type: "array", items: { type: "integer" } },
  batch_number: 0, expiry_date: 0, quantity: 1, free_quantity: 1, unit_cost: 2, line_total: 2, confidence: { type: "string", enum: ["high", "medium", "low"] }, note: 0 };
const INV_CLAUDE = { type: "object", additionalProperties: false, required: ["supplier_name", "invoice_number", "invoice_date", "total_amount", "lines"],
  properties: { supplier_name: typeOrNull("string"), invoice_number: typeOrNull("string"), invoice_date: typeOrNull("string"), total_amount: typeOrNull("number"),
    lines: { type: "array", items: { type: "object", additionalProperties: false, required: Object.keys(invLine), properties: build(invLine, typeOrNull) } } } };
const INV_GEMINI = { type: "object", required: ["lines"], propertyOrdering: ["supplier_name", "invoice_number", "invoice_date", "total_amount", "lines"],
  properties: { supplier_name: nullable("string"), invoice_number: nullable("string"), invoice_date: nullable("string"), total_amount: nullable("number"),
    lines: { type: "array", items: { type: "object", required: ["raw_text", "product_name", "catalogue_id", "alternative_ids", "batch_number", "expiry_date", "quantity", "unit_cost", "confidence"],
      properties: build(invLine, nullable), propertyOrdering: Object.keys(invLine) } } } };

export async function readInvoice(images: Image[], hint: string | null) {
  const drugs = (await db("drugs").where({ is_active: true }).orderBy("brand_name").select("id", "brand_name", "generic_name", "strength", "dosage_form", "quantity", "pack_size")) as CatDrug[];
  const suppliers = await db("suppliers").select("id", "name");
  const catalogue = drugs.map((d) => `${d.id} | ${d.brand_name} | ${d.generic_name} | ${d.strength ?? ""} | ${d.dosage_form} | pack ${d.pack_size ?? ""}`).join("\n");
  const system = `You read photographed supplier invoices / delivery notes for a pharmacy in Sri Lanka (printed or handwritten,
often phone photos). Extract the header and every product line so a storekeeper can record a Goods Receipt Note.
Mistakes put wrong stock or wrong expiry on the shelf, so be honest:
- confidence "high" only when product, batch, expiry, quantity and cost are all clearly legible; "medium" if you inferred
  something; "low" when guessing. note: plain words for the storekeeper, never mention catalogue ids.
- Never invent lines. Skip subtotal / tax / discount rows.
- catalogue_id: best matching id from the store catalogue below (name + strength), or null. alternative_ids: up to 4 others if unsure.
- batch_number exactly as printed. expiry_date as YYYY-MM-DD; if only month/year (e.g. 08/27 or AUG-2027) use the LAST day of that month.
- quantity: the number of items supplied as printed (packs/boxes if the invoice counts packs); put the pack description in pack_size
  (e.g. "10x10", "100s", "1x60ml"). free_quantity: free/bonus quantity if shown, else null.
- unit_cost: price per the same unit as quantity, before tax. line_total: the line amount as printed.
- supplier_name, invoice_number, invoice_date (YYYY-MM-DD) and total_amount from the header/footer.

STORE CATALOGUE (id | brand | generic | strength | form | units per pack):
${catalogue}`;
  const ask = "Read this supplier invoice." + (hint?.trim() ? `\nNote from the storekeeper: ${hint}` : "");
  const r = JSON.parse(await call(system, images, ask, INV_CLAUDE, INV_GEMINI, "invoice"));
  const byId = new Map(drugs.map((d) => [d.id, d]));
  const lines = (Array.isArray(r.lines) ? r.lines : []).map((l: any, i: number) => {
    const { matches, matched } = matchesFor(l, "product_name", drugs, byId);
    let exp = S(l, "expiry_date");
    if (exp && !(/^\d{4}-\d{2}-\d{2}$/.test(exp) && !Number.isNaN(Date.parse(exp)))) exp = null;
    let conf = S(l, "confidence") ?? "low";
    if (matched === null || exp === null || S(l, "batch_number") === null) conf = conf === "high" ? "medium" : conf;
    if (matched === null) conf = "low";
    return { line_no: i + 1, raw_text: S(l, "raw_text") ?? "", product_name: S(l, "product_name"), strength: S(l, "strength"), pack_size: S(l, "pack_size"),
      batch_number: S(l, "batch_number"), expiry_date: exp, quantity: I(l, "quantity"), free_quantity: I(l, "free_quantity"), unit_cost: D(l, "unit_cost"),
      line_total: D(l, "line_total"), confidence: conf, note: S(l, "note"), matched_drug_id: matched, matches };
  });
  const supName = S(r, "supplier_name");
  let supId: number | null = null;
  if (supName) {
    const best = suppliers.map((s) => ({ id: s.id, sc: similarity(supName, s.name) })).sort((a, b) => b.sc - a.sc)[0];
    if (best && best.sc >= 0.6) supId = best.id;
  }
  const warnings: string[] = [];
  if (!lines.length) warnings.push("No product lines were found. Check the photo shows the invoice items.");
  if (lines.some((x: any) => x.matched_drug_id === null)) warnings.push("Some lines did not match a product in the catalogue — choose one or remove the line.");
  if (lines.some((x: any) => x.batch_number === null || x.expiry_date === null)) warnings.push("Some lines are missing batch or expiry — copy them from the pack.");
  if (supName && supId === null) warnings.push(`Supplier "${supName}" is not in the supplier list — select it by hand.`);
  return { supplier_name: supName, matched_supplier_id: supId, invoice_number: S(r, "invoice_number"), invoice_date: S(r, "invoice_date"),
    total_amount: D(r, "total_amount"), lines, warnings, model: model() };
}
