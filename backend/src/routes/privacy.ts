/**
 * Data Protection (PDPA No. 9 of 2022, as amended by No. 22 of 2025) — the ERP's compliance workspace.
 */
import { Router } from "express";
import { config } from "../config.js";
import { db } from "../db/knex.js";
import { G, requireRoles } from "../lib/auth.js";
import { badRequest, body, bool, date, h, idParam, int, notFound, str, todayUtc, uid } from "../lib/http.js";
import { verifyLedger } from "../lib/aiLedger.js";
import {
  anonymiseCustomer, CAPACITIES, dueDate, exportCustomer, getSettings, isChild, latestExtension, logAccess,
  privacyNotice, purgeAuditLog, purgeOcrImages, REFUSAL_GROUNDS, REQUEST_TYPES, retentionDue,
} from "../lib/privacy.js";

export const privacyRouter = Router();
const M = requireRoles(G.Manager);

const ref = async (table: string, prefix: string) => {
  const y = new Date().getUTCFullYear();
  const row = await db(table).where("reference", "like", `${prefix}-${y}-%`).count<{ n: string }[]>({ n: "*" }).first();
  return `${prefix}-${y}-${String(Number(row?.n ?? 0) + 1).padStart(4, "0")}`;
};
const pick = (b: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => k in b).map((k) => [k, b[k] === "" ? null : b[k]]));

// ── notice (any signed-in staff: shown to patients at the till) ──
privacyRouter.get("/notice", h(async (_req, res) => res.json(await privacyNotice())));
privacyRouter.get("/meta", (_req, res) => res.json({ request_types: REQUEST_TYPES, refusal_grounds: REFUSAL_GROUNDS, capacities: CAPACITIES }));

// ── staff confidentiality declaration and staff privacy notice (s.11 for staff data; Circular 01/2026 awareness) ──
export const DECLARATION_TOPIC = "Confidentiality declaration and staff privacy notice";
export const DECLARATION_TEXT = [
  "I will access patient personal data, including health data, only when needed for my work at this pharmacy (PDPA s.6, s.7).",
  "I will not copy, photograph, share or disclose patient data to anyone not authorised, during or after my employment (s.10).",
  "I will report any suspected loss, theft or wrongful disclosure of personal data to the manager immediately (s.23).",
  "I understand that every view and change of patient data is logged under my name.",
  "Staff privacy notice: the pharmacy processes my name, NIC, contact details, sign-in times, actions and IP address to run the system, keep it secure and meet legal duties (Sch. I(b),(c),(f)). These records are kept for the audit retention period, are not sent abroad, and I may exercise my rights under ss.13-16 through the Data Protection Officer.",
];
privacyRouter.get("/my-declaration", h(async (req, res) => {
  const last = await db("privacy_training").where({ user_id: uid(req), topic: DECLARATION_TOPIC, confidentiality_signed: true }).orderBy("completed_on", "desc").first();
  const due = !last || String(last.completed_on instanceof Date ? last.completed_on.toISOString() : last.completed_on).slice(0, 10) < new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  res.json({ text: DECLARATION_TEXT, signed_on: last?.completed_on ?? null, due });
}));
privacyRouter.post("/my-declaration", h(async (req, res) => {
  if (bool(body(req), "agree") !== true) throw badRequest("Tick the box to agree to the declaration.");
  await db("privacy_training").insert({ user_id: uid(req), topic: DECLARATION_TOPIC, completed_on: todayUtc(), confidentiality_signed: true, recorded_by_user_id: uid(req), created_at: new Date() });
  res.json({ ok: true });
}));

// ── settings (controller, DPO, retention, cross-border) ──
const SETTING_KEYS = ["controller_name", "controller_address", "controller_phone", "controller_email", "controller_registration", "dpo_name", "dpo_email", "dpo_phone",
  "dpo_outsourced", "dpo_reported_to_authority_on", "customer_retention_years", "ocr_image_retention_days", "audit_retention_years", "ai_cross_border_enabled",
  "ai_cross_border_instrument", "notice_extra", "programme_last_reviewed_on", "ai_provider_zdr_confirmed", "ai_provider_terms_reference"];
privacyRouter.get("/settings", M, h(async (_req, res) => res.json(await getSettings())));
privacyRouter.put("/settings", requireRoles(["SystemAdministrator"]), h(async (req, res) => {
  const b = body(req), old = await getSettings();
  const upd: Record<string, unknown> = pick(b, SETTING_KEYS);
  for (const k of ["customer_retention_years", "ocr_image_retention_days", "audit_retention_years"]) if (k in upd) {
    const v = Number(upd[k]); if (!Number.isInteger(v) || v < 1 || v > 100 * 365) throw badRequest("Retention periods must be whole numbers above zero."); upd[k] = v;
  }
  if (upd.ai_provider_zdr_confirmed === true && !String(upd.ai_provider_terms_reference ?? old.ai_provider_terms_reference ?? "").trim())
    throw badRequest("Record the reference of the paid Google account terms (no training, no retention) before allowing photo mode.");
  if (upd.ai_cross_border_enabled === true && !String(upd.ai_cross_border_instrument ?? old.ai_cross_border_instrument ?? "").trim())
    throw badRequest("Record the binding instrument adopted with the AI provider (PDPA s.26(2)) before turning on AI reading abroad.");
  // a changed notice is a new version: patients must be shown it again (Schedule V item 2)
  const noticeKeys = ["controller_name", "controller_address", "controller_phone", "controller_email", "dpo_name", "dpo_email", "dpo_phone", "customer_retention_years", "ocr_image_retention_days", "ai_cross_border_enabled", "ai_cross_border_instrument", "notice_extra"];
  if (noticeKeys.some((k) => k in upd && String(upd[k] ?? "") !== String(old[k] ?? ""))) upd.notice_version = (old.notice_version ?? 1) + 1;
  upd.updated_at = new Date(); upd.updated_by_user_id = uid(req);
  const [s] = await db("privacy_settings").where({ id: 1 }).update(upd).returning("*");
  res.json(s);
}));

// ── per-patient: consent, notice, export, anonymise ──
privacyRouter.get("/customers/:id/consents", requireRoles(G.Pos), h(async (req, res) => {
  res.json(await db("consent_records").where({ customer_id: idParam(req) }).orderBy("created_at", "desc"));
}));
privacyRouter.post("/customers/:id/consents", requireRoles(G.Pos), h(async (req, res) => {
  const id = idParam(req), b = body(req);
  const c = await db("customers").where({ id }).first();
  if (!c) throw notFound();
  if (c.anonymised_at) throw badRequest("This patient's data has been anonymised.");
  const purpose = str(b, "purpose") ?? "";
  if (!["privacy_notice", "marketing", "ai_cross_border", "guardian_consent"].includes(purpose)) throw badRequest("Unknown consent purpose.");
  const granted = bool(b, "granted") ?? true;
  const s = await getSettings(), now = new Date();
  const out = await db.transaction(async (tx) => {
    const [r] = await tx("consent_records").insert({ customer_id: id, purpose, granted, method: str(b, "method") ?? "in_person", notice_version: s.notice_version,
      note: str(b, "note"), recorded_by_user_id: uid(req), created_at: now }).returning("*");
    if (purpose === "privacy_notice" && granted) await tx("customers").where({ id }).update({ privacy_notice_given_at: now, privacy_notice_version: s.notice_version });
    if (purpose === "marketing") await tx("customers").where({ id }).update({ marketing_consent: granted, marketing_consent_at: now });
    return r;
  });
  res.json(out);
}));
privacyRouter.get("/customers/:id/export", M, h(async (req, res) => {
  const id = idParam(req), data = await exportCustomer(id);
  if (!data) throw notFound();
  logAccess(req, "customers", id, `EXPORT customer data (s.13) #${id}`);
  res.setHeader("Content-Disposition", `attachment; filename="personal-data-customer-${id}.json"`);
  res.json(data);
}));
privacyRouter.post("/customers/:id/anonymise", M, h(async (req, res) => {
  const id = idParam(req), reason = str(body(req), "reason")?.trim();
  if (!reason) throw badRequest("Give the reason (e.g. erasure request reference, or end of retention period).");
  const out = await db.transaction((tx) => anonymiseCustomer(tx, id, reason, uid(req)));
  if (!out) throw notFound();
  res.json(out);
}));
privacyRouter.post("/customers/:id/restrict", M, h(async (req, res) => {
  const id = idParam(req), b = body(req), on = bool(b, "restricted") ?? true;
  const [c] = await db("customers").where({ id }).update({ processing_restricted_at: on ? new Date() : null, processing_restricted_reason: on ? str(b, "reason") : null, updated_at: new Date() }).returning("*");
  if (!c) throw notFound();
  res.json({ id, processing_restricted_at: c.processing_restricted_at });
}));

// ── data subject requests (Part II, s.17) ──
privacyRouter.get("/requests", M, h(async (_req, res) => {
  const rows = await db("data_subject_requests").orderBy("received_on", "desc").orderBy("id", "desc");
  const today = todayUtc();
  res.json(rows.map((r) => ({ ...r, deadline: r.extended_to ?? r.due_on, overdue: ["Open", "Extended"].includes(r.status) && (r.extended_to ?? r.due_on) < today })));
}));
privacyRouter.post("/requests", M, h(async (req, res) => {
  const b = body(req);
  const type = str(b, "request_type") ?? "";
  if (!REQUEST_TYPES[type]) throw badRequest("Choose the type of request.");
  const name = str(b, "subject_name")?.trim();
  if (!name) throw badRequest("Enter the data subject's name.");
  const capacity = str(b, "requester_capacity") ?? "self";
  if (!(CAPACITIES as readonly string[]).includes(capacity)) throw badRequest("Unknown requester capacity.");
  if (capacity !== "self" && !str(b, "requester_name")?.trim()) throw badRequest("Enter the name of the person making the request on the data subject's behalf (s.17(5)).");
  const received = date(b, "received_on") ?? todayUtc();
  const customerId = int(b, "customer_id");
  if (customerId !== null && !(await db("customers").where({ id: customerId }).first())) throw badRequest("Customer not found.");
  const now = new Date();
  const [r] = await db("data_subject_requests").insert({
    reference: await ref("data_subject_requests", "DSR"), request_type: type, customer_id: customerId, subject_name: name, subject_contact: str(b, "subject_contact"),
    requester_name: str(b, "requester_name"), requester_capacity: capacity, identity_verified_by: str(b, "identity_verified_by"), details: str(b, "details"),
    received_on: received, due_on: dueDate(received), status: "Open", handled_by_user_id: uid(req), created_at: now, updated_at: now,
  }).returning("*");
  res.json(r);
}));
privacyRouter.post("/requests/:id/extend", M, h(async (req, res) => {
  const id = idParam(req), b = body(req);
  const r = await db("data_subject_requests").where({ id }).first();
  if (!r) throw notFound();
  if (!["Open", "Extended"].includes(r.status)) throw badRequest("This request is already closed.");
  const to = date(b, "extended_to"), reason = str(b, "extension_reason")?.trim();
  if (!to || !reason) throw badRequest("Give the new date and the reason for the extension (s.17(1A)).");
  if (to <= r.due_on) throw badRequest("The new date must be after the original one-month deadline.");
  if (to > latestExtension(r.received_on)) throw badRequest(`An extension cannot go past three months from receipt (${latestExtension(r.received_on)}).`);
  if (todayUtc() > r.due_on) throw badRequest("The subject must be told of an extension before the one-month deadline passes (s.17(1B)).");
  const [u] = await db("data_subject_requests").where({ id }).update({ extended_to: to, extension_reason: reason, extension_notified_on: date(b, "extension_notified_on") ?? todayUtc(), status: "Extended", updated_at: new Date() }).returning("*");
  res.json(u);
}));
privacyRouter.post("/requests/:id/decide", M, h(async (req, res) => {
  const id = idParam(req), b = body(req);
  const r = await db("data_subject_requests").where({ id }).first();
  if (!r) throw notFound();
  if (!["Open", "Extended"].includes(r.status)) throw badRequest("This request is already closed.");
  const status = str(b, "status") ?? "";
  if (!["Granted", "PartlyGranted", "Refused", "Withdrawn"].includes(status)) throw badRequest("Choose the decision.");
  const ground = str(b, "refusal_ground");
  const reason = str(b, "decision_reason")?.trim() ?? null;
  if (status === "Refused" || status === "PartlyGranted") {
    if (!ground || !REFUSAL_GROUNDS[ground]) throw badRequest("A refusal must name its ground under s.17(2).");
    if (!reason) throw badRequest("Record the reasons for the refusal (s.17(3)).");
    if (bool(b, "appeal_right_informed") !== true) throw badRequest("The subject must be told of the right to appeal to the Data Protection Authority (s.17(1C)).");
  }
  // erasure / withdrawal carried out by the system when granted and linked to a patient
  let action: unknown = null;
  if ((status === "Granted") && r.customer_id) {
    if (r.request_type === "erase") action = await db.transaction((tx) => anonymiseCustomer(tx, r.customer_id, `Erasure request ${r.reference}`, uid(req)));
    if (r.request_type === "withdraw_consent") {
      await db("customers").where({ id: r.customer_id }).update({ marketing_consent: false, marketing_consent_at: new Date() });
      await db("consent_records").insert({ customer_id: r.customer_id, purpose: "marketing", granted: false, method: "request", note: r.reference, recorded_by_user_id: uid(req) });
    }
    if (r.request_type === "object") await db("customers").where({ id: r.customer_id }).update({ processing_restricted_at: new Date(), processing_restricted_reason: `Objection ${r.reference}` });
  }
  const [u] = await db("data_subject_requests").where({ id }).update({
    status, refusal_ground: ground ?? null, decision_reason: reason, responded_on: date(b, "responded_on") ?? todayUtc(), response_method: str(b, "response_method") ?? "written",
    appeal_right_informed: bool(b, "appeal_right_informed") ?? false, updated_at: new Date(),
  }).returning("*");
  res.json({ ...u, action });
}));

// ── simple registers ──
function register(path: string, table: string, keys: string[], opts: { prefix?: string; required: string[]; order: string }) {
  privacyRouter.get(path, M, h(async (_req, res) => res.json(await db(table).orderBy(opts.order, "desc"))));
  privacyRouter.post(path, M, h(async (req, res) => {
    const b = body(req), row = pick(b, keys);
    for (const k of opts.required) if (row[k] === undefined || row[k] === null || String(row[k]).trim() === "") throw badRequest(`${k.replace(/_/g, " ")} is required.`);
    const now = new Date();
    if (opts.prefix) row.reference = await ref(table, opts.prefix);
    const extra: Record<string, unknown> = { created_at: now };
    if (table !== "privacy_training") extra.updated_at = now;
    if (table === "data_breaches") extra.reported_by_user_id = uid(req);
    if (table === "privacy_complaints") extra.handled_by_user_id = uid(req);
    if (table === "privacy_training") extra.recorded_by_user_id = uid(req);
    const [r] = await db(table).insert({ ...row, ...extra }).returning("*");
    res.json(r);
  }));
  if (table !== "privacy_training") privacyRouter.patch(`${path}/:id`, M, h(async (req, res) => {
    const [r] = await db(table).where({ id: idParam(req) }).update({ ...pick(body(req), keys), updated_at: new Date() }).returning("*");
    if (!r) throw notFound();
    res.json(r);
  }));
}
register("/breaches", "data_breaches", ["detected_at", "occurred_at", "description", "data_categories", "subjects_affected", "severity", "containment_actions", "contained_at", "authority_notified_at", "subjects_notified_at", "root_cause", "lessons", "status"], { prefix: "BR", required: ["detected_at", "description"], order: "detected_at" });
register("/complaints", "privacy_complaints", ["received_on", "complainant", "contact", "details", "status", "outcome", "closed_on"], { prefix: "CMP", required: ["received_on", "complainant", "details"], order: "received_on" });
register("/processors", "data_processors", ["name", "service", "country", "data_categories", "cross_border", "contract_reference", "safeguards", "contract_expires_on", "last_reviewed_on", "is_active"], { required: ["name", "service", "country"], order: "id" });
register("/activities", "processing_activities", ["name", "purpose", "legal_basis", "data_categories", "data_subjects", "special_category", "recipients", "retention", "safeguards", "cross_border", "sort_order"], { required: ["name", "purpose", "legal_basis", "data_categories", "data_subjects"], order: "sort_order" });
register("/dpia", "dpia_records", ["title", "processing_description", "risks", "mitigations", "residual_risk", "dpo_consulted", "assessed_on", "next_review_on", "status"], { required: ["title", "processing_description", "risks", "mitigations", "assessed_on"], order: "assessed_on" });
register("/training", "privacy_training", ["user_id", "topic", "completed_on", "confidentiality_signed"], { required: ["user_id", "topic", "completed_on"], order: "completed_on" });

// ── retention (s.9) ──
privacyRouter.get("/retention", M, h(async (_req, res) => res.json(await retentionDue())));
privacyRouter.post("/retention/run", M, h(async (req, res) => {
  const due = await retentionDue();
  let customers = 0;
  for (const r of due.rows) { await db.transaction((tx) => anonymiseCustomer(tx, r.id, `End of ${due.years}-year retention period (s.9)`, uid(req))); customers++; }
  res.json({ customers_anonymised: customers, ocr_files_removed: await purgeOcrImages(), audit_rows_removed: await purgeAuditLog() });
}));

// ── AI data flow audit: every request sent to an outside AI service, hash-chained ──
privacyRouter.get("/ai-ledger", M, h(async (req, res) => {
  const take = Math.min(Math.max(Number(req.query.take ?? 200) || 200, 1), 1000);
  const mode = typeof req.query.mode === "string" ? req.query.mode : null;
  const q = db("ai_transmissions").orderBy("id", "desc").limit(take);
  if (mode) q.where({ mode });
  const totals = await db("ai_transmissions").select("mode").count({ n: "*" }).groupBy("mode");
  res.json({ rows: await q, totals: Object.fromEntries(totals.map((t: any) => [t.mode, Number(t.n)])) });
}));
privacyRouter.get("/ai-ledger/verify", M, h(async (req, res) => {
  const v = await verifyLedger();
  // anchor: the verified head hash goes into the audit log, so cutting entries off the end is detectable later
  await db("audit_logs").insert({ user_id: uid(req), action: "VERIFY AI ledger", entity_type: "ai_transmissions", entity_id: null, new_value: JSON.stringify({ ok: v.ok, checked: v.checked, head: v.head }), created_at: new Date() }).catch(() => {});
  res.json(v);
}));

// ── live compliance check, section by section ──
type Check = { section: string; title: string; status: "pass" | "warn" | "fail" | "org"; detail: string };
privacyRouter.get("/compliance", M, h(async (_req, res) => {
  const s = await getSettings(), today = todayUtc();
  const count = async (q: any) => Number((await q.count({ n: "*" }).first())?.n ?? 0);
  const [custTotal, noNotice, oldNotice, children, childNoGuardian, openReq, overdueReq, refusedNoGround, openBreaches, unnotifiedBreaches,
    openComplaints, processors, procNoContract, procExpired, activities, dpiaApproved, dpiaOverdue, trainedUsers, activeUsers] = await Promise.all([
    count(db("customers").whereNull("anonymised_at")),
    count(db("customers").whereNull("anonymised_at").whereNull("privacy_notice_given_at")),
    count(db("customers").whereNull("anonymised_at").whereNotNull("privacy_notice_given_at").where("privacy_notice_version", "<", s.notice_version ?? 1)),
    db("customers").whereNull("anonymised_at").whereNotNull("dob").select("id", "dob", "guardian_name"),
    Promise.resolve(0),
    count(db("data_subject_requests").whereIn("status", ["Open", "Extended"])),
    count(db("data_subject_requests").whereIn("status", ["Open", "Extended"]).whereRaw("coalesce(extended_to, due_on) < ?", [today])),
    count(db("data_subject_requests").whereIn("status", ["Refused", "PartlyGranted"]).where((w) => w.whereNull("refusal_ground").orWhereNull("decision_reason"))),
    count(db("data_breaches").whereNot({ status: "Closed" })),
    count(db("data_breaches").whereNull("authority_notified_at").whereIn("severity", ["High", "Medium"])),
    count(db("privacy_complaints").whereNot({ status: "Closed" })),
    count(db("data_processors").where({ is_active: true })),
    count(db("data_processors").where({ is_active: true }).where((w) => w.whereNull("contract_reference").orWhere("contract_reference", "like", "%attach the signed reference%"))),
    count(db("data_processors").where({ is_active: true }).where("contract_expires_on", "<", today)),
    count(db("processing_activities")),
    count(db("dpia_records").where({ status: "Approved" })),
    count(db("dpia_records").where("next_review_on", "<", today)),
    db("privacy_training").countDistinct<{ n: string }[]>({ n: "user_id" }).first().then((r) => Number(r?.n ?? 0)),
    count(db("users").where({ is_active: true })),
  ]);
  const kids = (children as any[]).filter((c) => isChild(c.dob));
  const kidsNoGuardian = kids.filter((c) => !c.guardian_name).length;
  void childNoGuardian;
  const lateBreaches = await count(db("data_breaches").whereIn("severity", ["High", "Medium"]).where((w) =>
    w.whereRaw("authority_notified_at > detected_at + interval '72 hours'").orWhere((x) => x.whereNull("authority_notified_at").where("detected_at", "<", new Date(Date.now() - 72 * 3_600_000)))));
  const ledger = await verifyLedger();
  const photoNoTerms = await count(db("ai_transmissions").where({ mode: "photo" }).where((w) => w.whereNull("legal_basis").orWhere("legal_basis", "not like", "%provider terms%")));
  const ret = await retentionDue();
  const aiOn = !!(config.ocr.geminiKey || config.ocr.anthropicKey);
  const c: Check[] = [];
  const add = (section: string, title: string, ok: boolean | "warn" | "org", detail: string) =>
    c.push({ section, title, status: ok === "org" ? "org" : ok === "warn" ? "warn" : ok ? "pass" : "fail", detail });

  add("s.2", "Application of the Act", "org", "The Act applies: personal data is processed in Sri Lanka by a Sri Lankan pharmacy.");
  add("s.5 / Sch. I, II", "Lawful basis recorded for every processing activity", activities > 0, `${activities} processing activities recorded with their legal basis (health data under Sch. II(g)).`);
  add("s.6", "Specified, explicit, legitimate purposes", activities > 0, "Purposes are recorded per activity and shown in the privacy notice. Data is not used for other purposes (no marketing without consent).");
  add("s.7", "Data minimisation", true, "Only name and phone are mandatory; email, address, DOB, gender and clinical notes are optional. Stock roles cannot see patient data.");
  add("s.8", "Accuracy", true, "Patient details can be corrected at any time (POS/ERP); rectification requests are tracked (s.15).");
  add("s.9", "Retention limits", ret.rows.length === 0 ? true : "warn", ret.rows.length ? `${ret.rows.length} patient(s) inactive for more than ${ret.years} years are due for anonymisation (Data Protection > Retention).` : `No patient past the ${ret.years}-year retention period. AI photos kept ${s.ocr_image_retention_days} days; audit log ${s.audit_retention_years} years (automatic daily clean-up).`);
  add("s.10", "Encryption of patient files and backups at rest", !!config.fileKey, config.fileKey ? "AES-256-GCM encryption is on for prescription scans, bill copies, AI photos and backups." : "FILE_ENCRYPTION_KEY is not set: patient files and backups are stored unencrypted.");
  add("s.10", "Encryption in transit", config.isProd ? (config.trustProxy ? true : "warn") : "warn", config.isProd ? "Production mode: cookies are Secure behind HTTPS (nginx/TLS). Confirm the certificate is valid." : "Development mode: run behind HTTPS (see STARTUP.md) before live use.");
  add("s.10", "Access control and accountability", true, "Role-based access on every endpoint; patient records, prescriptions and scans are restricted to pharmacists/managers; every view of a patient record and every change is logged; lockout after 5 failed logins; login rate limit.");
  add("s.11 / Sch. V", "Privacy notice given to patients", custTotal === 0 ? true : noNotice === 0 && oldNotice === 0 ? true : "warn", `${noNotice} of ${custTotal} patients have no record of being given the notice; ${oldNotice} saw an older version (v${s.notice_version}). The notice is shown in the POS when a patient is registered.`);
  add("s.12(1)(a)", "Catalogued records of processing", activities >= 6, `${activities} records of processing.`);
  add("s.12(1)(c) / s.24", "Data protection impact assessment", dpiaApproved > 0 ? (dpiaOverdue ? "warn" : true) : false, dpiaApproved ? `${dpiaApproved} approved DPIA(s); ${dpiaOverdue} past review date.` : "The DPIA for health-data processing is still in Draft: review it with the DPO and mark it Approved.");
  add("s.12(1)(d),(e)", "Governance and internal oversight", s.programme_last_reviewed_on ? true : "warn", s.programme_last_reviewed_on ? `Programme last reviewed on ${s.programme_last_reviewed_on}.` : "Record the date management last reviewed the data protection programme (Settings).");
  add("s.12(1)(f)", "Complaints and breach identification", true, `${openComplaints} open complaint(s); ${openBreaches} open breach record(s).`);
  add("s.12(1)(g)", "Periodic monitoring", s.programme_last_reviewed_on && s.programme_last_reviewed_on >= new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10) ? true : "warn", "Review this page and the programme at least once a year.");
  add("s.12(1)(h) / Part II", "Data subject rights can be exercised", true, "Access (export), withdrawal, objection (restriction), rectification, erasure (anonymisation) and automated-decision review are handled in the Requests register.");
  add("s.13", "Right of access", true, "One-click export of everything held about a patient (JSON), with the Schedule V notice.");
  add("s.14", "Withdrawal of consent / objection", true, "Marketing consent can be withdrawn; objection marks the patient record as restricted.");
  add("s.15", "Rectification", true, "Patient details are editable; requests tracked.");
  add("s.16", "Erasure", true, "Anonymisation removes identity and shreds scans; sales totals stay (tax law) without identity.");
  add("s.17", "Requests answered within one month (max. three)", overdueReq === 0 && refusedNoGround === 0, `${openReq} open request(s), ${overdueReq} overdue, ${refusedNoGround} refusal(s) without a recorded s.17(2) ground.`);
  add("s.17(6)", "Requests are free of charge", true, "The system has no fee for requests.");
  add("s.18", "Automated decisions", true, "No decision is made solely by automated processing: AI suggestions are always checked and confirmed by a pharmacist.");
  add("s.19", "Right of appeal communicated", refusedNoGround === 0, "Refusals cannot be saved without confirming the subject was told of the right to appeal to the Authority.");
  add("s.20", "Data Protection Officer appointed and published", s.dpo_name && s.dpo_email ? (s.dpo_reported_to_authority_on ? true : "warn") : false, s.dpo_name ? `DPO: ${s.dpo_name}${s.dpo_outsourced ? " (outsourced)" : ""}. ${s.dpo_reported_to_authority_on ? `Reported to the Authority on ${s.dpo_reported_to_authority_on}.` : "Not yet communicated to the Authority (s.20(4))."}` : "No DPO recorded. A pharmacy processing health data at scale should appoint one (s.20(1)(b)(ii)).");
  add("s.21", "Processors bound by contract", processors === 0 ? true : procNoContract === 0 && procExpired === 0 ? true : false, `${processors} active processor(s); ${procNoContract} without a signed contract reference; ${procExpired} with an expired contract.`);
  add("s.22", "Processor obligations", "org", "Ensure the hosting and AI providers' contracts include confidentiality, audit, written-instruction and return/erase clauses.");
  add("s.23", "Breach notification", unnotifiedBreaches === 0, unnotifiedBreaches ? `${unnotifiedBreaches} medium/high breach(es) not yet notified to the Authority.` : "No un-notified breaches. Use the Breaches register to record and notify.");
  add("s.23", "Breaches notified within 72 hours of detection", lateBreaches === 0, lateBreaches ? `${lateBreaches} medium/high breach(es) notified to the Authority later than 72 hours after detection, or still not notified past 72 hours (draft breach rules).` : "Every medium/high breach was notified within 72 hours of detection.");
  add("s.11 (staff)", "Staff privacy notice and confidentiality declaration", activeUsers > 0 && trainedUsers >= activeUsers ? true : "warn", "Each staff member is asked at sign-in to read the staff privacy notice and sign the confidentiality declaration (renewed yearly).");
  add("s.25", "Risk mitigation before processing", dpiaApproved > 0 ? true : "warn", "Mitigations are recorded in the DPIA.");
  add("s.26", "Cross-border data flow (AI reading)", !aiOn ? true : s.ai_cross_border_enabled && String(s.ai_cross_border_instrument ?? "").trim() ? true : "warn", !aiOn ? "No AI provider is configured: no personal data leaves Sri Lanka." : s.ai_cross_border_enabled ? `Allowed under the recorded instrument: ${s.ai_cross_border_instrument}` : "AI provider configured, but prescription reading abroad is blocked unless the patient explicitly consents for that scan (s.26(3)(a)). Record the binding instrument to allow it generally.");
  add("s.10 / s.26", "AI requests recorded in a tamper-evident ledger", ledger.ok, ledger.ok ? `${ledger.checked} request(s) to outside AI services recorded; the hash chain verifies (no entry changed or removed).` : `Ledger check failed at entry #${ledger.broken_at}: ${ledger.reason}`);
  add("s.26", "Private mode: no photo or identity sent by default", photoNoTerms === 0, photoNoTerms ? `${photoNoTerms} photo-mode request(s) without recorded provider terms.` : "Prescriptions are read on our server; only de-identified text is sent. Photo mode needs the paid no-retention terms, pharmacist approval and a s.26 basis.");
  add("s.27 / Part IV", "Solicited (marketing) messages", true, "The system sends no marketing messages. Marketing consent is recorded per patient for future use.");
  add("Sch. II(a)", "Children's data (under 16)", kidsNoGuardian === 0, `${kids.length} patient(s) under 16; ${kidsNoGuardian} without parent/guardian details.`);
  add("Sch. III", "Consent can be demonstrated", true, "Every consent and withdrawal is stored with date, method, notice version and the staff member who recorded it.");
  add("Circular 01/2026", "Staff awareness and training", activeUsers > 0 && trainedUsers >= activeUsers ? true : "warn", `${trainedUsers} of ${activeUsers} active staff have a recorded data-protection training / confidentiality declaration.`);
  add("s.38-39", "Penalty readiness", "org", "Penalties up to Rs. 10 million per non-compliance. Keep this page green: an effective programme (s.12) is a mitigating factor (s.39(c)).");

  const score = c.filter((x) => x.status !== "org");
  res.json({ generated_at: new Date().toISOString(), act: "Personal Data Protection Act, No. 9 of 2022 (as amended by Act No. 22 of 2025)",
    summary: { pass: score.filter((x) => x.status === "pass").length, warn: score.filter((x) => x.status === "warn").length, fail: score.filter((x) => x.status === "fail").length, total: score.length },
    checks: c });
}));
