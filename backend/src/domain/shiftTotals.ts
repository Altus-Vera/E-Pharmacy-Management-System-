import type { Tx } from "../db/knex.js";

/** A shift's figures, worked out from the sales and returns linked to it (or read from the frozen totals once closed). */
export type Totals = {
  sales_count: number; gross_sales: number; discount_total: number; net_sales: number; cash_sales: number; card_sales: number; other_sales: number;
  void_count: number; void_total: number; return_count: number; return_total: number; items_sold: number; opening_cash: number; expected_cash: number;
  first_invoice: string | null; last_invoice: string | null; last_sale_at: Date | null;
};
const r2 = (n: number) => Math.round(n * 100) / 100;

export const openFor = (tx: Tx, userId: number) => tx("shifts").where({ user_id: userId, status: "Open" }).first();

export async function compute(tx: Tx, s: { id: number; opening_cash: number }): Promise<Totals> {
  const inv = await tx("invoices as i").where("i.shift_id", s.id)
    .select("i.invoice_number", "i.status", "i.subtotal", "i.discount_amount", "i.total_amount", "i.payment_mode", "i.created_at",
      tx.raw("COALESCE((SELECT SUM(quantity) FROM invoice_items it WHERE it.invoice_id = i.id), 0)::int AS units"));
  const done = inv.filter((i) => i.status === "Completed");
  const voids = inv.filter((i) => i.status === "Cancelled");
  const refunds = (await tx("sales_returns").where({ shift_id: s.id }).whereNot({ status: "Rejected" }).select("refund_amount")).map((r) => r.refund_amount as number);
  const by = (m: string) => r2(done.filter((i) => i.payment_mode === m).reduce((a, i) => a + i.total_amount, 0));
  const cash = by("Cash"), refundTotal = r2(refunds.reduce((a, b) => a + b, 0));
  const ordered = [...done].sort((a, b) => +a.created_at - +b.created_at);
  return {
    sales_count: done.length, gross_sales: r2(done.reduce((a, i) => a + i.subtotal, 0)), discount_total: r2(done.reduce((a, i) => a + i.discount_amount, 0)),
    net_sales: r2(done.reduce((a, i) => a + i.total_amount, 0)), cash_sales: cash, card_sales: by("Card"), other_sales: by("Other"),
    void_count: voids.length, void_total: r2(voids.reduce((a, i) => a + i.total_amount, 0)), return_count: refunds.length, return_total: refundTotal,
    items_sold: done.reduce((a, i) => a + Number(i.units), 0), opening_cash: s.opening_cash,
    // refunds are paid out of the drawer
    expected_cash: r2(s.opening_cash + cash - refundTotal),
    first_invoice: ordered[0]?.invoice_number ?? null, last_invoice: ordered.at(-1)?.invoice_number ?? null, last_sale_at: ordered.at(-1)?.created_at ?? null,
  };
}

/** Copies the figures onto the shift row so the closed report never changes. */
export const frozenColumns = (t: Totals, counted: number) => ({
  sales_count: t.sales_count, gross_sales: t.gross_sales, discount_total: t.discount_total, net_sales: t.net_sales, cash_sales: t.cash_sales,
  card_sales: t.card_sales, other_sales: t.other_sales, void_count: t.void_count, void_total: t.void_total, return_count: t.return_count,
  return_total: t.return_total, items_sold: t.items_sold, expected_cash: t.expected_cash, cash_difference: r2(counted - t.expected_cash),
});

export const fromFrozen = (s: Record<string, any>): Totals => ({
  sales_count: s.sales_count, gross_sales: s.gross_sales, discount_total: s.discount_total, net_sales: s.net_sales, cash_sales: s.cash_sales,
  card_sales: s.card_sales, other_sales: s.other_sales, void_count: s.void_count, void_total: s.void_total, return_count: s.return_count,
  return_total: s.return_total, items_sold: s.items_sold, opening_cash: s.opening_cash, expected_cash: s.expected_cash,
  first_invoice: null, last_invoice: null, last_sale_at: null,
});

export async function topItems(tx: Tx, shiftId: number, take = 10) {
  const rows = await tx("invoice_items as it").join("invoices as i", "i.id", "it.invoice_id").join("drugs as d", "d.id", "it.drug_id")
    .where("i.shift_id", shiftId).andWhere("i.status", "Completed")
    .groupBy("d.brand_name").select("d.brand_name as name", tx.raw("SUM(it.quantity)::int AS quantity"), tx.raw("SUM(it.line_total) AS amount"))
    .orderBy("amount", "desc").limit(take);
  return rows.map((r) => ({ name: r.name, quantity: Number(r.quantity), amount: Number(r.amount) }));
}
