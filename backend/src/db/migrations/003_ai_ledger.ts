import type { Knex } from "knex";

/** Tamper-evident record of every request sent to an outside AI service (PDPA s.10, s.12, s.26). Additive only. */
export async function up(k: Knex): Promise<void> {
  await k.schema.createTable("ai_transmissions", (t) => {
    t.increments("id");
    t.string("created_iso", 30).notNullable();            // exact time string covered by the hash
    t.integer("user_id"); t.string("username", 100);
    t.string("purpose", 30).notNullable();                 // prescription | invoice
    t.string("mode", 20).notNullable();                    // private (text only, identity removed) | photo | document
    t.string("provider", 30).notNullable(); t.string("model", 100).notNullable(); t.string("endpoint", 300).notNullable();
    t.text("legal_basis");
    t.integer("image_count").notNullable().defaultTo(0);
    t.integer("payload_bytes").notNullable(); t.string("payload_sha256", 64).notNullable();
    t.text("sent_text");                                   // private mode: the exact de-identified text that left the server
    t.jsonb("redactions");
    t.string("outcome", 40).notNullable(); t.string("response_sha256", 64);
    t.string("prev_hash", 64).notNullable(); t.string("entry_hash", 64).notNullable().unique();
  });
  await k.schema.alterTable("privacy_settings", (t) => {
    t.boolean("ai_provider_zdr_confirmed").notNullable().defaultTo(false);   // paid account; provider does not train on or keep the data
    t.text("ai_provider_terms_reference");
  });
}

export async function down(k: Knex): Promise<void> {
  await k.schema.dropTableIfExists("ai_transmissions");
  await k.schema.alterTable("privacy_settings", (t) => { t.dropColumn("ai_provider_zdr_confirmed"); t.dropColumn("ai_provider_terms_reference"); });
}
