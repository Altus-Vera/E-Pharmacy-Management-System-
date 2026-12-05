import type { Tx } from "../db/knex.js";
import { HttpError, todayUtc } from "../lib/http.js";

/**
 * Batch-level stock: batches are the source of truth. Selling order is FIFO (oldest received first);
 * expired batches are never sold. Call sync() at the end so the drug row mirrors its batches.
 * All functions run inside the caller's transaction and lock the rows they change.
 */
export type Batch = { id: number; drug_id: number; batch_number: string | null; expiry_date: string | null; manufactured_date: string | null;
  quantity_received: number; quantity_remaining: number; unit_cost: number | null; selling_price: number; pack_selling_price: number | null;
  received_at: Date; source: string; goods_receipt_item_id: number | null };
export type Drug = Record<string, any> & { id: number; brand_name: string; unit_price: number; batch_number: string | null; expiry_date: string | null };

export class StockError extends HttpError { constructor(m: string) { super(400, m); } }

export const isSellable = (b: Batch, today = todayUtc()) => b.quantity_remaining > 0 && (b.expiry_date === null || b.expiry_date >= today);

/** Batches with stock that may be sold, oldest first. */
export async function sellable(tx: Tx, drugId: number, lock = false): Promise<Batch[]> {
  const q = tx("drug_batches").where({ drug_id: drugId }).andWhere("quantity_remaining", ">", 0)
    .andWhere((w) => w.whereNull("expiry_date").orWhere("expiry_date", ">=", todayUtc())).orderBy([{ column: "received_at" }, { column: "id" }]);
  return (lock ? q.forUpdate() : q) as unknown as Batch[];
}

export async function receive(tx: Tx, drug: Drug, qty: number, sellingPrice: number, source: string,
  opt: { batchNo?: string | null; expiry?: string | null; mfg?: string | null; unitCost?: number | null; packPrice?: number | null } = {}): Promise<Batch> {
  const now = new Date();
  const [b] = await tx("drug_batches").insert({
    drug_id: drug.id, batch_number: opt.batchNo ?? null, expiry_date: opt.expiry ?? null, manufactured_date: opt.mfg ?? null,
    quantity_received: qty, quantity_remaining: qty, unit_cost: opt.unitCost ?? null, selling_price: sellingPrice,
    pack_selling_price: opt.packPrice ?? null, received_at: now, source, created_at: now, updated_at: now,
  }).returning("*");
  return b as Batch;
}

/** Takes qty out FIFO. Sales skip expired batches; write-offs/returns may include them (expired first). */
export async function consumeFifo(tx: Tx, drug: Drug, qty: number, includeExpired = false): Promise<{ batch: Batch; qty: number }[]> {
  const today = todayUtc();
  let q = tx("drug_batches").where({ drug_id: drug.id }).andWhere("quantity_remaining", ">", 0);
  if (!includeExpired) q = q.andWhere((w) => w.whereNull("expiry_date").orWhere("expiry_date", ">=", today));
  let batches = (await q.orderBy([{ column: "received_at" }, { column: "id" }]).forUpdate()) as Batch[];
  if (includeExpired) batches = [...batches].sort((a, b) => Number(!(a.expiry_date && a.expiry_date < today)) - Number(!(b.expiry_date && b.expiry_date < today)));
  const available = batches.reduce((s, b) => s + b.quantity_remaining, 0);
  if (available < qty) throw new StockError(`Insufficient stock for ${drug.brand_name}: ${available} available`);
  const taken: { batch: Batch; qty: number }[] = [];
  let left = qty;
  for (const b of batches) {
    if (left === 0) break;
    const t = Math.min(left, b.quantity_remaining);
    await take(tx, b, drug, t);
    taken.push({ batch: b, qty: t });
    left -= t;
  }
  return taken;
}

export async function take(tx: Tx, b: Batch, drug: Drug, qty: number): Promise<void> {
  const fresh = (await tx("drug_batches").where({ id: b.id }).forUpdate().first()) as Batch;
  if (!fresh || qty > fresh.quantity_remaining)
    throw new StockError(`Batch ${b.batch_number ?? b.id} of ${drug.brand_name} has only ${fresh?.quantity_remaining ?? 0} left`);
  await tx("drug_batches").where({ id: b.id }).update({ quantity_remaining: fresh.quantity_remaining - qty, updated_at: new Date() });
  b.quantity_remaining = fresh.quantity_remaining - qty;
}

/** Puts stock back into its original batch (void / return); falls back to the newest batch, or a new one. */
export async function restore(tx: Tx, drug: Drug, batchId: number | null | undefined, qty: number): Promise<void> {
  let b = batchId ? ((await tx("drug_batches").where({ id: batchId, drug_id: drug.id }).forUpdate().first()) as Batch | undefined) : undefined;
  b ??= (await tx("drug_batches").where({ drug_id: drug.id }).orderBy([{ column: "received_at", order: "desc" }, { column: "id", order: "desc" }]).forUpdate().first()) as Batch | undefined;
  if (!b) { await receive(tx, drug, qty, drug.unit_price, "Return", { batchNo: drug.batch_number, expiry: drug.expiry_date }); return; }
  await tx("drug_batches").where({ id: b.id }).update({ quantity_remaining: b.quantity_remaining + qty, updated_at: new Date() });
}

/** Recomputes the drug rows from their batches: quantity, and price / batch / expiry of the batch on sale. */
export async function sync(tx: Tx, ...drugIds: number[]): Promise<void> {
  const today = todayUtc();
  for (const id of [...new Set(drugIds)]) {
    const batches = (await tx("drug_batches").where({ drug_id: id }).andWhere("quantity_remaining", ">", 0)
      .orderBy([{ column: "received_at" }, { column: "id" }])) as Batch[];
    const upd: Record<string, unknown> = { quantity: batches.reduce((s, b) => s + b.quantity_remaining, 0) };
    const current = batches.find((b) => isSellable(b, today)) ?? batches[0];
    if (current) Object.assign(upd, { unit_price: current.selling_price, batch_number: current.batch_number, expiry_date: current.expiry_date, manufactured_date: current.manufactured_date });
    await tx("drugs").where({ id }).update(upd);
  }
}

export async function lockDrug(tx: Tx, id: number): Promise<Drug | undefined> {
  return (await tx("drugs").where({ id }).forUpdate().first()) as Drug | undefined;
}
