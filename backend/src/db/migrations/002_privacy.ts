import type { Knex } from "knex";

/**
 * Personal Data Protection Act, No. 9 of 2022 (as amended by Act No. 22 of 2025).
 * Additive only: new tables and new nullable / defaulted columns. No existing data is changed.
 */
const ts = (t: Knex.CreateTableBuilder, ...cols: string[]) => cols.forEach((c) => t.timestamp(c, { useTz: false }));
const now = (k: Knex) => k.raw("(now() at time zone 'utc')");

export async function up(k: Knex): Promise<void> {
  // s.20 DPO, Schedule V controller identity, s.9 retention, s.26 cross-border safeguards: one settings row
  await k.schema.createTable("privacy_settings", (t) => {
    t.integer("id").primary();
    t.string("controller_name", 200); t.text("controller_address"); t.string("controller_phone", 40); t.string("controller_email", 150);
    t.string("controller_registration", 100);
    t.string("dpo_name", 150); t.string("dpo_email", 150); t.string("dpo_phone", 40); t.boolean("dpo_outsourced").notNullable().defaultTo(false);
    t.date("dpo_reported_to_authority_on");
    t.integer("customer_retention_years").notNullable().defaultTo(10);
    t.integer("ocr_image_retention_days").notNullable().defaultTo(90);
    t.integer("audit_retention_years").notNullable().defaultTo(7);
    t.boolean("ai_cross_border_enabled").notNullable().defaultTo(false);
    t.text("ai_cross_border_instrument");            // s.26(2): the binding instrument adopted with the AI provider
    t.integer("notice_version").notNullable().defaultTo(1);
    t.text("notice_extra");
    t.date("programme_last_reviewed_on");             // s.12(1)(g)
    t.timestamp("updated_at", { useTz: false }); t.integer("updated_by_user_id");
  });

  // Schedule V / Schedule III / s.14 / Schedule II(a) child consent / s.27 solicited messages
  await k.schema.alterTable("customers", (t) => {
    t.timestamp("privacy_notice_given_at", { useTz: false }); t.integer("privacy_notice_version");
    t.boolean("marketing_consent").notNullable().defaultTo(false); t.timestamp("marketing_consent_at", { useTz: false });
    t.string("guardian_name", 150); t.string("guardian_relationship", 40); t.string("guardian_contact", 20);
    t.timestamp("anonymised_at", { useTz: false });
    t.timestamp("processing_restricted_at", { useTz: false }); t.text("processing_restricted_reason");
  });

  // Schedule III(a): the controller must be able to demonstrate consent; s.14 withdrawal history
  await k.schema.createTable("consent_records", (t) => {
    t.increments("id"); t.integer("customer_id").notNullable().references("id").inTable("customers").index();
    t.string("purpose", 40).notNullable();          // privacy_notice | marketing | ai_cross_border | guardian_consent
    t.boolean("granted").notNullable(); t.string("method", 40); t.integer("notice_version"); t.text("note");
    t.integer("recorded_by_user_id"); t.timestamp("created_at", { useTz: false }).notNullable().defaultTo(now(k));
  });

  // Part II rights + s.17 deadlines (1 month, extendable to 3) + s.17(3) refusal records + s.19 appeal
  await k.schema.createTable("data_subject_requests", (t) => {
    t.increments("id"); t.string("reference", 30).notNullable().unique();
    t.string("request_type", 30).notNullable();      // access | withdraw_consent | object | rectify | erase | review_automated
    t.integer("customer_id").references("id").inTable("customers").onDelete("SET NULL").index();
    t.string("subject_name", 150).notNullable(); t.string("subject_contact", 150);
    t.string("requester_name", 150); t.string("requester_capacity", 30).notNullable().defaultTo("self"); // s.17(5)
    t.string("identity_verified_by", 100); t.text("details");
    t.date("received_on").notNullable(); t.date("due_on").notNullable();
    t.date("extended_to"); t.text("extension_reason"); t.date("extension_notified_on");
    t.string("status", 20).notNullable().defaultTo("Open"); // Open | Extended | Granted | PartlyGranted | Refused | Withdrawn
    t.string("refusal_ground", 40); t.text("decision_reason"); t.date("responded_on"); t.string("response_method", 40);
    t.boolean("appeal_right_informed").notNullable().defaultTo(false);
    t.integer("handled_by_user_id"); ts(t, "created_at", "updated_at");
  });

  // s.23 breach notification + s.12(1)(f) identify breaches
  await k.schema.createTable("data_breaches", (t) => {
    t.increments("id"); t.string("reference", 30).notNullable().unique();
    t.timestamp("detected_at", { useTz: false }).notNullable(); t.timestamp("occurred_at", { useTz: false });
    t.text("description").notNullable(); t.text("data_categories"); t.integer("subjects_affected");
    t.string("severity", 10).notNullable().defaultTo("Medium"); t.text("containment_actions"); t.timestamp("contained_at", { useTz: false });
    t.timestamp("authority_notified_at", { useTz: false }); t.timestamp("subjects_notified_at", { useTz: false });
    t.text("root_cause"); t.text("lessons"); t.string("status", 20).notNullable().defaultTo("Open");
    t.integer("reported_by_user_id"); ts(t, "created_at", "updated_at");
  });

  // s.12(1)(f) complaints and inquiries
  await k.schema.createTable("privacy_complaints", (t) => {
    t.increments("id"); t.string("reference", 30).notNullable().unique();
    t.date("received_on").notNullable(); t.string("complainant", 150).notNullable(); t.string("contact", 150);
    t.text("details").notNullable(); t.string("status", 20).notNullable().defaultTo("Open"); t.text("outcome"); t.date("closed_on");
    t.integer("handled_by_user_id"); ts(t, "created_at", "updated_at");
  });

  // s.21 processors / s.26 cross-border recipients
  await k.schema.createTable("data_processors", (t) => {
    t.increments("id"); t.string("name", 150).notNullable(); t.text("service").notNullable(); t.string("country", 80).notNullable();
    t.text("data_categories"); t.boolean("cross_border").notNullable().defaultTo(false);
    t.text("contract_reference"); t.text("safeguards"); t.date("contract_expires_on"); t.date("last_reviewed_on");
    t.boolean("is_active").notNullable().defaultTo(true); ts(t, "created_at", "updated_at");
  });

  // s.12(1)(a) catalogued records of processing (how ss.5–11 are implemented)
  await k.schema.createTable("processing_activities", (t) => {
    t.increments("id"); t.string("name", 150).notNullable(); t.text("purpose").notNullable(); t.string("legal_basis", 200).notNullable();
    t.text("data_categories").notNullable(); t.text("data_subjects").notNullable(); t.boolean("special_category").notNullable().defaultTo(false);
    t.text("recipients"); t.text("retention"); t.text("safeguards"); t.text("cross_border"); t.integer("sort_order").notNullable().defaultTo(0);
    ts(t, "created_at", "updated_at");
  });

  // s.24 / s.25 data protection impact assessments
  await k.schema.createTable("dpia_records", (t) => {
    t.increments("id"); t.string("title", 200).notNullable(); t.text("processing_description").notNullable();
    t.text("risks").notNullable(); t.text("mitigations").notNullable(); t.string("residual_risk", 10).notNullable().defaultTo("Low");
    t.string("dpo_consulted", 150); t.date("assessed_on").notNullable(); t.date("next_review_on");
    t.string("status", 20).notNullable().defaultTo("Approved"); ts(t, "created_at", "updated_at");
  });

  // s.12(1)(c)/(d)/(e)/(g) + Annexure 1 of DPA Circular 01/2026: staff awareness and training
  await k.schema.createTable("privacy_training", (t) => {
    t.increments("id"); t.integer("user_id").notNullable().references("id").inTable("users").index();
    t.string("topic", 200).notNullable(); t.date("completed_on").notNullable(); t.boolean("confidentiality_signed").notNullable().defaultTo(false);
    t.integer("recorded_by_user_id"); t.timestamp("created_at", { useTz: false }).notNullable().defaultTo(now(k));
  });
}

export async function down(k: Knex): Promise<void> {
  for (const t of ["privacy_training", "dpia_records", "processing_activities", "data_processors", "privacy_complaints", "data_breaches", "data_subject_requests", "consent_records", "privacy_settings"])
    await k.schema.dropTableIfExists(t);
  await k.schema.alterTable("customers", (t) => {
    for (const c of ["privacy_notice_given_at", "privacy_notice_version", "marketing_consent", "marketing_consent_at", "guardian_name", "guardian_relationship", "guardian_contact", "anonymised_at", "processing_restricted_at", "processing_restricted_reason"]) t.dropColumn(c);
  });
}
