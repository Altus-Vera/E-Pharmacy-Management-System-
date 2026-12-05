import type { Tx } from "../db/knex.js";
import { sellable, type Batch, type Drug } from "./batchStock.js";

/**
 * Sale units (unit / strip / pack), the loose-selling rules and the "how much for N days" calculation.
 * Stock is counted in base units; a bill line sells quantity × units_per_sale_unit base units.
 */
export const SellModes = ["loose", "strip", "pack"] as const;
export const SaleUnits = ["unit", "strip", "pack"] as const;
export type FrequencyCode = { id: number; code: string; description: string; times_per_day: number | null; sort_order: number; is_active: boolean };

export const unitsPer = (d: Drug, saleUnit: string) =>
  saleUnit === "strip" ? Math.max(d.units_per_strip ?? 1, 1) : saleUnit === "pack" ? Math.max(d.pack_size ?? 1, 1) : 1;

/** Price of one sale unit from a batch. A pack may carry its own (usually lower) price. */
export const priceFor = (b: Batch, d: Drug, saleUnit: string) =>
  saleUnit === "pack" ? (b.pack_selling_price ?? b.selling_price * unitsPer(d, "pack"))
    : saleUnit === "strip" ? b.selling_price * unitsPer(d, "strip") : b.selling_price;

/** Null when the quantity is allowed by the drug's selling rule, otherwise the reason. */
export function saleUnitError(d: Drug, saleUnit: string, qty: number): string | null {
  if (!(SaleUnits as readonly string[]).includes(saleUnit)) return `Unknown sale unit '${saleUnit}'.`;
  if (saleUnit === "strip" && (d.units_per_strip ?? 0) < 1) return `${d.brand_name} has no strip size set.`;
  if (saleUnit === "pack" && (d.pack_size ?? 0) < 1 && d.sell_mode !== "pack") return `${d.brand_name} has no pack size set.`;
  const baseQty = qty * unitsPer(d, saleUnit);
  const why = d.non_loose_reason?.trim() ? ` (${d.non_loose_reason})` : "";
  if (d.sell_mode === "pack" && baseQty % unitsPer(d, "pack") !== 0)
    return `${d.brand_name} is sold in whole packs of ${unitsPer(d, "pack")} only${why}.`;
  if (d.sell_mode === "strip" && baseQty % unitsPer(d, "strip") !== 0 && baseQty % unitsPer(d, "pack") !== 0)
    return `${d.brand_name} is sold in whole strips of ${unitsPer(d, "strip")} only${why}.`;
  if (d.sell_mode === "loose" && saleUnit === "unit" && (d.min_loose_qty ?? 0) > 1 && qty < d.min_loose_qty)
    return `${d.brand_name}: at least ${d.min_loose_qty} ${d.base_unit}s when sold loose.`;
  return null;
}

const plural = (w: string, n: number) => (n === 1 ? w : w + "s");
export function unitLabel(d: Drug, saleUnit: string, qty: number): string {
  if (saleUnit === "strip") return `${qty} ${plural("strip", qty)} × ${unitsPer(d, saleUnit)} ${d.base_unit}`;
  if (saleUnit === "pack") return unitsPer(d, saleUnit) > 1 ? `${qty} ${plural("pack", qty)} × ${unitsPer(d, saleUnit)} ${d.base_unit}` : `${qty} ${plural(d.base_unit, qty)}`;
  return `${qty} ${plural(d.base_unit, qty)}`;
}

const fmtDose = (dose: number) => (dose === Math.floor(dose) ? String(dose) : String(Math.round(dose * 100) / 100));
export function directions(d: Drug, dose: number, f: FrequencyCode, days: number): string {
  const unit = d.dose_unit ?? d.base_unit;
  const u = dose === 1 && d.dose_unit == null ? unit : d.dose_unit == null ? unit + "s" : unit;
  return `${fmtDose(dose)} ${u}, ${f.description.toLowerCase()}, for ${days} day${days === 1 ? "" : "s"}`;
}

export type CalcLine = { drug_batch_id: number; batch_number: string | null; expiry_date: string | null; sale_unit: string; units_per_sale_unit: number;
  quantity: number; unit_price: number; line_total: number; label: string };
export type CalcResult = { drug_id: number; drug: string; sell_mode: string; non_loose_reason: string | null; base_unit: string; dose: number;
  dose_unit: string | null; frequency_code: string; times_per_day: number; days: number; units_needed: number; units_supplied: number;
  extra_units: number; total: number; directions: string; lines: CalcLine[]; warnings: string[]; available: boolean };

const r2 = (n: number) => Math.round(n * 100) / 100;

/** dose × frequency × days, rounded to what may be sold (loose / whole strips / whole packs), allocated FIFO and priced per batch. */
export async function calculate(tx: Tx, d: Drug, dose: number, f: FrequencyCode, days: number): Promise<CalcResult> {
  const warnings: string[] = [];
  const tpd = f.times_per_day ?? 0;
  const content = (d.content_per_unit ?? 0) > 0 ? d.content_per_unit : 1;
  let needed = Math.ceil((dose * tpd * days) / content - 0.0000001);
  if (needed < 1) needed = 1;
  const plan: [string, number][] = [];
  const pack = unitsPer(d, "pack"), strip = unitsPer(d, "strip");
  if (d.sell_mode === "pack") plan.push(pack > 1 ? ["pack", Math.ceil(needed / pack)] : ["unit", needed]);
  else if (d.sell_mode === "strip") {
    if (strip <= 1) plan.push(["unit", needed]);
    else {
      const strips = Math.ceil(needed / strip);
      if (pack > strip && pack % strip === 0 && strips * strip >= pack) {
        const packs = Math.floor((strips * strip) / pack);
        plan.push(["pack", packs]);
        const rest = strips - packs * (pack / strip);
        if (rest > 0) plan.push(["strip", rest]);
      } else plan.push(["strip", strips]);
    }
  } else {
    const units = Math.max(needed, d.min_loose_qty ?? 1);
    if (pack > 1 && units >= pack) {
      plan.push(["pack", Math.floor(units / pack)]);
      const rest = units % pack;
      if (rest > 0) plan.push(["unit", Math.max(rest, d.min_loose_qty ?? 1)]);
    } else plan.push(["unit", units]);
  }
  const batches = await sellable(tx, d.id);
  const left = new Map(batches.map((b) => [b.id, b.quantity_remaining]));
  const lines: CalcLine[] = [];
  let available = true;
  for (const [unit, qty] of plan) {
    const per = unitsPer(d, unit);
    let want = qty;
    for (const b of batches) {
      if (want === 0) break;
      const fit = Math.floor(left.get(b.id)! / per);
      if (fit <= 0) continue;
      const take = Math.min(fit, want);
      left.set(b.id, left.get(b.id)! - take * per);
      const price = priceFor(b, d, unit);
      const ex = lines.find((l) => l.drug_batch_id === b.id && l.sale_unit === unit);
      if (ex) { ex.quantity += take; ex.line_total = r2(price * ex.quantity); ex.label = unitLabel(d, unit, ex.quantity); }
      else lines.push({ drug_batch_id: b.id, batch_number: b.batch_number, expiry_date: b.expiry_date, sale_unit: unit, units_per_sale_unit: per,
        quantity: take, unit_price: price, line_total: r2(price * take), label: unitLabel(d, unit, take) });
      want -= take;
    }
    if (want > 0) available = false;
  }
  const supplied = lines.reduce((s, l) => s + l.quantity * l.units_per_sale_unit, 0);
  if (!available) warnings.push(`Only ${batches.reduce((s, b) => s + b.quantity_remaining, 0)} ${d.base_unit}s in sellable stock — not enough for ${days} days.`);
  if (supplied > needed && available) {
    const extra = supplied - needed;
    warnings.push(`${d.sell_mode === "loose" ? "Rounded" : d.sell_mode === "strip" ? "Sold in whole strips" : "Sold in whole packs"}: ${extra} extra ${d.base_unit}${extra === 1 ? "" : "s"}.`);
  }
  if ((d.max_days ?? 0) > 0 && days > d.max_days) warnings.push(`More than the ${d.max_days}-day maximum for ${d.brand_name}.`);
  if ((d.min_days ?? 0) > 0 && days < d.min_days) warnings.push(`Shorter than the ${d.min_days}-day minimum course for ${d.brand_name}.`);
  return { drug_id: d.id, drug: d.brand_name, sell_mode: d.sell_mode, non_loose_reason: d.non_loose_reason, base_unit: d.base_unit, dose,
    dose_unit: d.dose_unit, frequency_code: f.code, times_per_day: tpd, days, units_needed: needed, units_supplied: supplied,
    extra_units: Math.max(supplied - needed, 0), total: r2(lines.reduce((s, l) => s + l.line_total, 0)), directions: directions(d, dose, f, days),
    lines, warnings, available };
}
