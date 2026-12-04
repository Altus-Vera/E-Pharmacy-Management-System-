/**
 * JSON shapes returned to the POS/ERP. They match the former .NET API exactly:
 * snake_case keys, enums as snake_case strings ("system_administrator"), dates as "YYYY-MM-DD",
 * timestamps as ISO-8601 UTC, and navigation properties present (null / [] when not loaded).
 */
type Row = Record<string, unknown>;

/** "PartiallyReceived" → "partially_received" */
export const enumOut = (v: unknown) =>
  typeof v === "string" ? v.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase() : v;

/** Accepts "partially_received", "PartiallyReceived", "partiallyreceived" → the stored value, or null if unknown. */
export function enumIn<T extends string>(values: readonly T[], input: unknown): T | null {
  if (typeof input !== "string") return null;
  const k = input.replace(/[_\s-]/g, "").toLowerCase();
  return values.find((v) => v.toLowerCase() === k) ?? null;
}

export const E = {
  userType: ["Pharmacist", "StockManager", "PharmacyManager", "SystemAdministrator"] as const,
  dosageForm: ["Syrup", "Tablet", "Capsule", "Vial", "Other"] as const,
  gender: ["Male", "Female", "Other"] as const,
  reproduce: ["OneTime", "Recurrent"] as const,
  paymentMode: ["Cash", "Card", "Other"] as const,
  invoiceStatus: ["Completed", "Cancelled"] as const,
  poStatus: ["Draft", "Submitted", "PartiallyReceived", "Received", "Cancelled"] as const,
  movementType: ["Purchase", "Sale", "Adjustment", "ReturnToSupplier", "TransferIn", "TransferOut"] as const,
  referenceType: ["Invoice", "PurchaseOrder", "GoodsReceipt", "SupplierReturn", "Manual"] as const,
  transferStatus: ["Pending", "Approved", "InTransit", "Received", "Cancelled"] as const,
  adjustmentType: ["Increase", "Decrease"] as const,
  returnReason: ["Damaged", "Expired", "WrongItem", "PatientRefusal", "Other"] as const,
  returnStatus: ["Pending", "Approved", "Rejected"] as const,
};

function withEnums(row: Row | null | undefined, cols: string[]): Row | null {
  if (!row) return null;
  const o: Row = { ...row };
  for (const c of cols) if (c in o) o[c] = enumOut(o[c]);
  return o;
}

export const user = (r: Row | null | undefined) => {
  if (!r) return null;
  const { hashed_password: _h, ...rest } = r;   // the password hash never leaves the server
  return withEnums(rest, ["user_type"]);
};
export const category = (r: Row | null | undefined) => (r ? { ...r } : null);
export const supplier = (r: Row | null | undefined) => (r ? { ...r } : null);
export const batch = (r: Row | null | undefined) => (r ? { ...r } : null);
export const drug = (r: Row | null | undefined, nav: { category?: Row | null; supplier?: Row | null; batches?: Row[] } = {}) =>
  r ? { ...withEnums(r, ["dosage_form"]), category: category(nav.category), supplier: supplier(nav.supplier), batches: (nav.batches ?? []).map(batch) } : null;
export const customer = (r: Row | null | undefined) => withEnums(r, ["gender"]);
export const doctor = (r: Row | null | undefined) => (r ? { ...r } : null);
export const prescription = (r: Row | null | undefined, nav: { customer?: Row | null; doctor?: Row | null } = {}) =>
  r ? { ...withEnums(r, ["reproduce_type"]), customer: customer(nav.customer), doctor: doctor(nav.doctor) } : null;
export const invoiceItem = (r: Row, nav: { drug?: Row | null } = {}) => ({ ...r, invoice: null, drug: nav.drug ? drug(nav.drug) : null });
export const invoice = (r: Row | null | undefined, nav: { customer?: Row | null; doctor?: Row | null; prescription?: Row | null; items?: Row[]; itemDrugs?: Map<number, Row> } = {}) =>
  r ? {
    ...withEnums(r, ["payment_mode", "status"]),
    customer: customer(nav.customer), doctor: doctor(nav.doctor),
    // the prescription carries its patient / doctor when they are the bill's own (as the old API returned them)
    prescription: nav.prescription ? prescription(nav.prescription, { customer: nav.prescription.customer_id === r.customer_id ? nav.customer : null, doctor: nav.prescription.doctor_id != null && nav.prescription.doctor_id === r.doctor_id ? nav.doctor : null }) : null,
    items: (nav.items ?? []).map((i) => invoiceItem(i, { drug: nav.itemDrugs?.get(i.drug_id as number) })),
  } : null;
export const poItem = (r: Row, nav: { drug?: Row | null } = {}) => ({ ...r, purchase_order: null, drug: nav.drug ? drug(nav.drug) : null });
export const purchaseOrder = (r: Row | null | undefined, nav: { supplier?: Row | null; items?: Row[]; itemDrugs?: Map<number, Row> } = {}) =>
  r ? { ...withEnums(r, ["status"]), supplier: supplier(nav.supplier), items: (nav.items ?? []).map((i) => poItem(i, { drug: nav.itemDrugs?.get(i.drug_id as number) })) } : null;
export const grnItem = (r: Row) => ({ ...r, goods_receipt: null, drug: null });
export const goodsReceipt = (r: Row | null | undefined, nav: { supplier?: Row | null; items?: Row[] } = {}) =>
  r ? { ...r, purchase_order: null, supplier: supplier(nav.supplier), items: (nav.items ?? []).map(grnItem) } : null;
export const purchaseInvoice = (r: Row | null | undefined, nav: { supplier?: Row | null } = {}) =>
  r ? { ...r, supplier: supplier(nav.supplier), goods_receipt: null } : null;
export const requisition = (r: Row | null | undefined, nav: { drug?: Row | null } = {}) => (r ? { ...r, drug: nav.drug ? drug(nav.drug) : null } : null);
export const salesReturn = (r: Row | null | undefined, nav: { invoice?: Row | null; drug?: Row | null } = {}) =>
  r ? { ...withEnums(r, ["reason", "status"]), invoice: nav.invoice ? invoice(nav.invoice) : null, drug: nav.drug ? drug(nav.drug) : null } : null;
export const supplierReturn = (r: Row | null | undefined, nav: { supplier?: Row | null; drug?: Row | null } = {}) =>
  r ? { ...r, supplier: supplier(nav.supplier), drug: nav.drug ? drug(nav.drug) : null } : null;
export const outlet = (r: Row | null | undefined) => (r ? { ...r } : null);
export const transfer = (r: Row | null | undefined, nav: { from?: Row | null; to?: Row | null; drug?: Row | null } = {}) =>
  r ? { ...withEnums(r, ["status"]), from_outlet: outlet(nav.from), to_outlet: outlet(nav.to), drug: nav.drug ? drug(nav.drug) : null } : null;
export const adjustment = (r: Row | null | undefined, nav: { drug?: Row | null } = {}) =>
  r ? { ...withEnums(r, ["adjustment_type"]), drug: nav.drug ? drug(nav.drug) : null } : null;
export const movement = (r: Row | null | undefined) => (r ? { ...withEnums(r, ["movement_type", "reference_type"]), drug: null } : null);
export const priceAdjustment = (r: Row | null | undefined) => (r ? { ...r, drug: null } : null);
export const plain = (r: Row | null | undefined) => (r ? { ...r } : null);

/** Index rows by id. */
export const byId = <T extends Row>(rows: T[]) => new Map<number, T>(rows.map((r) => [r.id as number, r]));
export const groupBy = <T extends Row>(rows: T[], key: string) => {
  const m = new Map<number, T[]>();
  for (const r of rows) { const k = r[key] as number; (m.get(k) ?? m.set(k, []).get(k)!).push(r); }
  return m;
};
