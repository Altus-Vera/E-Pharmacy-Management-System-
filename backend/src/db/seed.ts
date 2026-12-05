import bcrypt from "bcryptjs";
import { db } from "./knex.js";

/** First run only: the four starting accounts (same as before). Never touches a database that already has users. */
export async function seedIfEmpty(): Promise<void> {
  const row = await db("users").count<{ n: string }[]>({ n: "*" }).first();
  if (Number(row?.n ?? 0) > 0) return;
  const now = new Date();
  const u = (name: string, nic: string, user_type: string, username: string, pw: string, contact_number: string) =>
    ({ name, nic, user_type, username, hashed_password: bcrypt.hashSync(pw, 11), contact_number, is_active: true, created_at: now, updated_at: now });
  await db("users").insert([
    u("System Administrator", "199012345678", "SystemAdministrator", "admin", "Admin@123", "0771234567"),
    u("Pharmacist One", "199112345678", "Pharmacist", "pharmacist", "Pharm@123", "0772345678"),
    u("Stock Manager", "199212345678", "StockManager", "stockmgr", "Stock@123", "0773456789"),
    u("Pharmacy Manager", "199312345678", "PharmacyManager", "manager", "Manager@123", "0774567890"),
  ]);
}

const empty = async (t: string) => Number((await db(t).count<{ n: string }[]>({ n: "*" }).first())?.n ?? 0) === 0;

/** PDPA starting records: the settings row and editable descriptions of this system's processing. Insert-only, never overwrites. */
export async function seedPrivacyDefaults(): Promise<void> {
  await db("privacy_settings").insert({ id: 1, updated_at: new Date() }).onConflict("id").ignore();
  const n = new Date();
  if (await empty("processing_activities")) await db("processing_activities").insert([
    { sort_order: 1, name: "Dispensing and sales", purpose: "Sell and dispense medicines, keep the sales record and prescription link", legal_basis: "Sch. II(g) health care by a licensed pharmacist; Sch. I(b) contract; Sch. I(c) legal obligation (NMRA Act, tax law)", data_categories: "Name, contact number, items bought, prescription link, pharmacist who verified", data_subjects: "Patients / customers", special_category: true, recipients: "None outside the pharmacy", retention: "Sales and prescription records: as required by law (default 10 years), then anonymised", safeguards: "Role-based access (pharmacists and managers only), audit log, encrypted files, TLS", cross_border: "None" },
    { sort_order: 2, name: "Patient profile and clinical remarks", purpose: "Safe dispensing (allergies, conditions), loyalty points", legal_basis: "Sch. II(g) health care; Sch. I(f) legitimate interest for loyalty", data_categories: "Name, contact, email, address, date of birth, gender, clinical remarks, guardian (for children)", data_subjects: "Patients, parents/guardians of children", special_category: true, recipients: "None", retention: "Anonymised after the retention period of inactivity", safeguards: "Clinical data visible to pharmacists and managers only; access logged", cross_border: "None" },
    { sort_order: 3, name: "Prescription scans and bill prescription copies", purpose: "Legal record that a prescription-only medicine was dispensed against a valid prescription", legal_basis: "Sch. II(g); Sch. I(c) NMRA regulations", data_categories: "Prescription image: patient name, age, diagnosis/medicines, doctor", data_subjects: "Patients, doctors", special_category: true, recipients: "None", retention: "As required by law (default 10 years)", safeguards: "Encrypted at rest (AES-256-GCM), served only to signed-in pharmacists/managers", cross_border: "None" },
    { sort_order: 4, name: "AI reading of prescription photos (Drop & Pick)", purpose: "Read handwritten prescriptions to suggest medicines to the pharmacist (the pharmacist decides)", legal_basis: "Sch. II(g); cross-border under s.26 (binding instrument with the AI provider, or the patient's explicit consent)", data_categories: "Prescription photo, cashier note", data_subjects: "Patients, doctors", special_category: true, recipients: "AI provider (processor) configured on the server", retention: "Photos deleted after the configured number of days (default 90)", safeguards: "Disabled until a s.26 instrument is recorded or the patient consents; provider does not train on API data; no decision is made automatically", cross_border: "Yes - to the AI provider's data centres" },
    { sort_order: 5, name: "Doctors' details", purpose: "Identify the prescriber; SLMC check for narcotics", legal_basis: "Sch. I(c) legal obligation; Sch. I(f) legitimate interest", data_categories: "Name, SLMC number, specialisation, hospital, contact", data_subjects: "Doctors", special_category: false, recipients: "None", retention: "While active, then on request", safeguards: "Staff access only", cross_border: "None" },
    { sort_order: 6, name: "Staff accounts and audit log", purpose: "Sign-in, accountability for every change, fraud prevention", legal_basis: "Sch. I(b) employment contract; Sch. I(f) security and fraud prevention (Sch. I(h)(iii),(iv))", data_categories: "Name, NIC, contact, username, sign-in times, actions performed, IP address", data_subjects: "Staff", special_category: false, recipients: "None", retention: "Audit log: default 7 years", safeguards: "Passwords hashed (bcrypt), lockout, personal fields masked in the audit log", cross_border: "None" },
  ].map((r) => ({ ...r, created_at: n, updated_at: n })));
  if (await empty("data_processors")) await db("data_processors").insert([
    { name: "Google (Gemini API)", service: "AI reading of prescription and supplier invoice photos", country: "Outside Sri Lanka (Google data centres)", data_categories: "Prescription photos (health data), supplier invoices", cross_border: true, contract_reference: "Google Cloud / Gemini API terms and Data Processing Addendum - attach the signed reference", safeguards: "Paid API: data not used to train models; encrypted in transit", is_active: true, created_at: n, updated_at: n },
    { name: "Anthropic (Claude API) - optional", service: "Alternative AI reading provider", country: "Outside Sri Lanka", data_categories: "Prescription photos (health data), supplier invoices", cross_border: true, contract_reference: "Anthropic Commercial Terms and Data Processing Addendum - attach the signed reference", safeguards: "API data not used for training; encrypted in transit", is_active: false, created_at: n, updated_at: n },
  ]);
  // added later: insert only if missing, so existing databases get them too
  if (!(await db("data_processors").where("name", "like", "Meta%WhatsApp%").first())) await db("data_processors").insert({
    name: "Meta (WhatsApp Business Platform)", service: "Receiving prescription photos and messages from customers on WhatsApp; sending replies",
    country: "Outside Sri Lanka (Meta data centres)", data_categories: "Customer phone number, WhatsApp profile name, prescription photos (health data), messages",
    cross_border: true, contract_reference: "WhatsApp Business Platform terms and Meta Data Processing Terms - attach the accepted reference",
    safeguards: "Messages end-to-end encrypted to Meta's Cloud API; webhook signed (HMAC-SHA256); photos stored encrypted here; deleted after the retention period or when the customer replies STOP",
    is_active: true, created_at: n, updated_at: n });
  if (!(await db("processing_activities").where({ name: "WhatsApp prescription intake" }).first())) await db("processing_activities").insert({
    sort_order: 7, name: "WhatsApp prescription intake", purpose: "Receive prescription photos sent by customers on WhatsApp and prepare their medicines",
    legal_basis: "Sch. II(g) health care by a licensed pharmacist; Sch. I(b) steps at the customer's request before a contract",
    data_categories: "Phone number, WhatsApp name, prescription photos, message text", data_subjects: "Patients / customers", special_category: true,
    recipients: "Meta (WhatsApp Business Platform) as processor", retention: "Photos and messages: the AI-photo retention period (default 90 days), or earlier on STOP",
    safeguards: "Signed webhook, encrypted storage, pharmacist-only inbox, access logging, automatic privacy notice reply", cross_border: "Meta (s.26: WhatsApp Business terms)",
    created_at: n, updated_at: n });
  if (await empty("dpia_records")) await db("dpia_records").insert({
    title: "Pharmacy POS/ERP - processing of patient health data", assessed_on: n.toISOString().slice(0, 10), status: "Draft", residual_risk: "Medium",
    processing_description: "Systematic processing of special-category (health) data of patients: sales, prescriptions, scans, clinical remarks, and optional AI reading of prescriptions abroad (s.24(1)(a)).",
    risks: "Unauthorised staff access to health data; loss or theft of the server or backups; disclosure through the AI provider abroad; keeping data longer than needed; children's data without guardian involvement.",
    mitigations: "Role-based access and access logging; AES-256-GCM encryption of files and backups; TLS; lockout and rate limits; AI disabled until s.26 safeguards are recorded; automatic retention and anonymisation; guardian details required for children under 16; DSR register with deadlines.",
  });
}
