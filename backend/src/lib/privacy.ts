/**
 * Personal Data Protection Act, No. 9 of 2022 (as amended by Act No. 22 of 2025): shared helpers.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { Request } from "express";
import { config } from "../config.js";
import { db, type Tx } from "../db/knex.js";
import { readProtected, shred } from "./files.js";
import { logger } from "./logger.js";

export type PrivacySettings = Record<string, any> & { id: 1 };
export const getSettings = async (tx: Tx = db): Promise<PrivacySettings> => (await tx("privacy_settings").where({ id: 1 }).first()) ?? { id: 1 };

/** "child" = below 16 years (s.56). */
export function isChild(dob: string | null | undefined, today = new Date()): boolean {
  if (!dob) return false;
  const [y, m, d] = dob.split("-").map(Number);
  let age = today.getUTCFullYear() - y;
  if (today.getUTCMonth() + 1 < m || (today.getUTCMonth() + 1 === m && today.getUTCDate() < d)) age--;
  return age < 16;
}

/** s.17(1) as amended: answer within one month of receipt. */
export function dueDate(received: string): string {
  const d = new Date(received + "T00:00:00Z");
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + 1);
  if (d.getUTCDate() !== day) d.setUTCDate(0);   // 31 Jan → 28/29 Feb
  return d.toISOString().slice(0, 10);
}
/** s.17(1A): an extension may not go past three months from receipt. */
export function latestExtension(received: string): string {
  const d = new Date(received + "T00:00:00Z");
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + 3);
  if (d.getUTCDate() !== day) d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

/** s.17(2) refusal grounds, exactly as listed in the Act. */
export const REFUSAL_GROUNDS: Record<string, string> = {
  national_security: "s.17(2)(a) national security",
  public_order: "s.17(2)(b) public order",
  inquiry: "s.17(2)(c) an inquiry, investigation or procedure under any written law",
  crime: "s.17(2)(d) prevention, detection, investigation or prosecution of criminal offences",
  rights_of_others: "s.17(2)(e) the rights and freedoms of other persons under any written law",
  not_feasible: "s.17(2)(f) technical and operational feasibility",
  identity_not_established: "s.17(2)(g) the identity of the data subject could not be established",
  required_by_law: "s.17(2)(h) processing is required under a written law (e.g. NMRA / tax record keeping)",
};
export const REQUEST_TYPES: Record<string, string> = {
  access: "Access to personal data (s.13)",
  withdraw_consent: "Withdraw consent (s.14(1))",
  object: "Stop further processing (s.14(2))",
  rectify: "Rectify or complete (s.15)",
  erase: "Erase (s.16)",
  review_automated: "Review an automated decision (s.18)",
};
export const CAPACITIES = ["self", "parent", "guardian", "court_appointed", "authorised", "heir"] as const;   // s.17(5)

/** Schedule V, item 1: what every patient must be told when their data is collected. */
export async function privacyNotice(tx: Tx = db) {
  const s = await getSettings(tx);
  const controller = s.controller_name || "[Pharmacy name - set in Data Protection > Settings]";
  const lines = [
    { item: "(a) Who we are", text: `${controller}${s.controller_address ? ", " + s.controller_address : ""}. Phone: ${s.controller_phone || "-"}. Email: ${s.controller_email || "-"}.` },
    { item: "(b) Data Protection Officer", text: s.dpo_name ? `${s.dpo_name}. Email: ${s.dpo_email || "-"}. Phone: ${s.dpo_phone || "-"}.` : "[DPO contact - set in Data Protection > Settings]" },
    { item: "(c) Why we use your data and the legal basis", text: "To dispense and sell medicines safely, keep the prescription record the law requires, and give loyalty points. Legal basis: health care by a licensed pharmacist (PDPA Schedule II(g)), our contract with you (Schedule I(b)) and our legal duties under the NMRA Act and tax law (Schedule I(c))." },
    { item: "(d) Legitimate interests", text: "Loyalty points and preventing fraud (Schedule I(f))." },
    { item: "(e) What we collect", text: "Name, phone, and if you choose: email, address, date of birth, gender, allergies/clinical notes; your prescriptions and what you buy. For a child under 16: the parent or guardian's name and contact." },
    { item: "(f) Consent and withdrawing it", text: "Marketing messages are only sent with your consent. You can withdraw consent at any time, free of charge, by telling any staff member or the DPO. Withdrawal does not affect what was lawfully done before." },
    { item: "(g) Who we share it with", text: "No one outside the pharmacy, except authorities when the law requires it" + (s.ai_cross_border_enabled ? ", and our AI service provider when a prescription photo is read automatically (see (h))." : ".") },
    { item: "(h) Transfers outside Sri Lanka", text: s.ai_cross_border_enabled ? `If a prescription photo is read by our AI service, the photo is processed outside Sri Lanka under: ${s.ai_cross_border_instrument || "your explicit consent"}.` : "None." },
    { item: "(i) How long we keep it", text: `Sales and prescription records: ${s.customer_retention_years ?? 10} years after your last visit (legal record keeping), then your details are anonymised. AI reading photos: ${s.ocr_image_retention_days ?? 90} days.` },
    { item: "(j) Your rights", text: "Ask for a copy of your data (s.13), withdraw consent or ask us to stop (s.14), correct it (s.15), erase it (s.16), and ask for a human review of any automated decision (s.18). Requests are free and answered within one month (extendable to three months, and we will tell you if so)." },
    { item: "(k) Complaints", text: "You may complain to us, and you have the right to complain or appeal to the Data Protection Authority of Sri Lanka (www.dpa.gov.lk, info@dpa.gov.lk)." },
    { item: "(l) Must you give your data?", text: "Your name and phone are needed to dispense prescription medicines (the law requires the prescription record). Other details are optional; without them we cannot give loyalty points or record allergies." },
    { item: "(m) Automated decisions", text: "None. Software may suggest medicines from a prescription photo, but a pharmacist always checks and decides." },
  ];
  return { version: s.notice_version ?? 1, controller, lines, extra: s.notice_extra ?? null };
}

/** Records who opened which patient's data (accountability, s.10 / s.12). Never blocks the request. */
export function logAccess(req: Request, entity: string, entityId: number | null, what: string) {
  db("audit_logs").insert({ user_id: req.user?.id ?? null, action: `READ ${what}`.slice(0, 300), entity_type: entity.slice(0, 50), entity_id: entityId,
    new_value: null, ip_address: (req.ip ?? "").slice(0, 45) || null, created_at: new Date() })
    .catch((e: Error) => logger.warn({ err: e.message }, "Access log write failed"));
}

/** Everything held about one patient (s.13 access request / Schedule V). */
export async function exportCustomer(customerId: number) {
  const c = await db("customers").where({ id: customerId }).first();
  if (!c) return null;
  const [invoices, prescriptions, consents, requests] = await Promise.all([
    db("invoices").where({ customer_id: customerId }).orderBy("created_at"),
    db("prescriptions").where({ customer_id: customerId }).orderBy("created_at"),
    db("consent_records").where({ customer_id: customerId }).orderBy("created_at"),
    db("data_subject_requests").where({ customer_id: customerId }).orderBy("created_at"),
  ]);
  const items = await db("invoice_items as i").join("drugs as d", "d.id", "i.drug_id").whereIn("i.invoice_id", invoices.map((x) => x.id))
    .select("i.invoice_id", "d.brand_name", "d.generic_name", "i.quantity", "i.sale_unit", "i.unit_price", "i.line_total", "i.directions");
  const rxCopies = await db("bill_prescriptions").whereIn("invoice_id", invoices.map((x) => x.id)).select("invoice_id", "queue_date", "note", "files");
  return {
    generated_at: new Date().toISOString(),
    notice: await privacyNotice(),
    profile: c,
    purchases: invoices.map((i) => ({ invoice_number: i.invoice_number, date: i.created_at, total: i.total_amount, status: i.status, payment_mode: i.payment_mode,
      items: items.filter((x) => x.invoice_id === i.id).map(({ invoice_id: _i, ...rest }) => rest) })),
    prescriptions: prescriptions.map((p) => ({ id: p.id, issue_date: p.issue_date, details: p.drug_details_text, reproduce_type: p.reproduce_type, has_scan: !!p.scan_file_path })),
    prescription_copies_on_bills: rxCopies.map((r) => ({ invoice_id: r.invoice_id, date: r.queue_date, note: r.note, pages: String(r.files).split("|").filter(Boolean).length })),
    consent_history: consents, requests,
  };
}

/**
 * Erasure (s.16) / end of retention (s.9): removes everything that identifies the patient.
 * Sales totals stay (tax law) but are no longer linked to an identifiable person.
 * Prescription scans are shredded. Returns what was done.
 */
export async function anonymiseCustomer(tx: Tx, customerId: number, reason: string, userId: number | null) {
  const c = await tx("customers").where({ id: customerId }).forUpdate().first();
  if (!c) return null;
  if (c.anonymised_at) return { already: true, files_removed: 0 };
  const rxs = await tx("prescriptions").where({ customer_id: customerId });
  const files: string[] = rxs.map((r) => r.scan_file_path).filter(Boolean).map((p: string) => path.join(config.uploadsDir, p));
  const invIds = (await tx("invoices").where({ customer_id: customerId }).select("id")).map((r) => r.id);
  const copies = invIds.length ? await tx("bill_prescriptions").whereIn("invoice_id", invIds) : [];
  for (const b of copies) for (const f of String(b.files).split("|").filter(Boolean)) files.push(path.join(config.privateUploadsDir, "bill-rx", path.basename(f)));
  const now = new Date();
  await tx("customers").where({ id: customerId }).update({
    name: `Anonymised #${customerId}`, contact_number: "0000000000", email: null, address: null, dob: null, gender: null, clinical_remarks: null,
    guardian_name: null, guardian_relationship: null, guardian_contact: null, marketing_consent: false, is_active: false, anonymised_at: now, updated_at: now,
  });
  await tx("prescriptions").where({ customer_id: customerId }).update({ drug_details_text: null, scan_file_path: null, is_active: false, updated_at: now });
  if (copies.length) await tx("bill_prescriptions").whereIn("id", copies.map((b) => b.id)).update({ note: null, files: "" });
  await tx("audit_logs").insert({ user_id: userId, action: `ANONYMISE customer: ${reason}`.slice(0, 300), entity_type: "customers", entity_id: customerId, created_at: now });
  for (const f of files) await shred(f);
  return { already: false, files_removed: files.length };
}

/** s.9 retention: patients with no activity for the retention period. */
export async function retentionDue(tx: Tx = db) {
  const s = await getSettings(tx);
  const years = Number(s.customer_retention_years ?? 10);
  const cutoff = new Date(); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);
  const rows = await tx("customers as c").whereNull("c.anonymised_at")
    .leftJoin(tx("invoices").select("customer_id").max({ last: "created_at" }).groupBy("customer_id").as("i"), "i.customer_id", "c.id")
    .whereRaw("coalesce(i.last, c.updated_at, c.created_at) < ?", [cutoff])
    .select("c.id", "c.name", tx.raw("coalesce(i.last, c.updated_at, c.created_at) as last_activity"));
  return { years, cutoff: cutoff.toISOString().slice(0, 10), rows };
}

/** s.9: AI-reading photos and their read/confirm records past their retention days are shredded. */
export async function purgeOcrImages(): Promise<number> {
  const s = await getSettings();
  const days = Number(s.ocr_image_retention_days ?? 90);
  const cutoff = Date.now() - days * 86_400_000;
  let n = 0;
  for (const dir of [path.join(config.uploadsDir, "rx-ocr")]) {
    for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
      const p = path.join(dir, f);
      try { if ((await fs.stat(p)).mtimeMs < cutoff) { await shred(p); n++; } } catch { /* skip */ }
    }
  }
  return n;
}

/** s.9 for the audit log itself. */
export async function purgeAuditLog(): Promise<number> {
  const s = await getSettings();
  const cutoff = new Date(); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - Number(s.audit_retention_years ?? 7));
  return db("audit_logs").where("created_at", "<", cutoff).del();
}

/** Daily housekeeping: OCR photos and old audit rows. Patient anonymisation needs a manager's click (legal holds). */
export function startRetentionJobs() {
  const run = async () => {
    try {
      const a = await purgeOcrImages(), b = await purgeAuditLog();
      const { purgeWhatsapp } = await import("./whatsapp.js");
      const c = await purgeWhatsapp(Number((await getSettings()).ocr_image_retention_days ?? 90));
      if (a || b || c) logger.info({ ocr_files: a, audit_rows: b, whatsapp_items: c }, "Retention clean-up done");
    } catch (e) { logger.warn({ err: (e as Error).message }, "Retention clean-up failed"); }
  };
  setTimeout(run, 60_000).unref();
  setInterval(run, 24 * 3_600_000).unref();
}

export const readJsonProtected = async (p: string) => JSON.parse((await readProtected(p)).toString("utf8"));
