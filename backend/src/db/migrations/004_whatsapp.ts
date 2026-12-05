import type { Knex } from "knex";

/** WhatsApp prescription inbox (Cloud API). Additive only. */
export async function up(k: Knex): Promise<void> {
  // one inbox item = one customer's prescription (photos + message text sent close together)
  await k.schema.createTable("whatsapp_inbox", (t) => {
    t.increments("id");
    t.string("from_phone", 30).notNullable().index(); t.string("profile_name", 200);
    t.integer("customer_id").references("id").inTable("customers").index();
    t.string("status", 20).notNullable().defaultTo("New").index();     // New | Opened | Done | Dismissed | Deleted
    t.timestamp("first_at", { useTz: false }).notNullable(); t.timestamp("last_at", { useTz: false }).notNullable();
    t.timestamp("acknowledged_at", { useTz: false });
    t.integer("handled_by_user_id"); t.timestamp("handled_at", { useTz: false });
    t.timestamp("deleted_at", { useTz: false }); t.string("deleted_reason", 200);
    t.boolean("simulated").notNullable().defaultTo(false);
  });
  // every message in and out (replies included), for audit
  await k.schema.createTable("whatsapp_messages", (t) => {
    t.increments("id");
    t.integer("inbox_id").references("id").inTable("whatsapp_inbox").index();
    t.string("wa_message_id", 200).unique();
    t.string("direction", 5).notNullable();                  // in | out
    t.string("kind", 20).notNullable();                      // text | image | document | other
    t.text("body"); t.string("file", 200); t.string("mime", 100);
    t.string("send_status", 60);                             // out: sent | failed ... | not sent (...)
    t.integer("sent_by_user_id");
    t.timestamp("created_at", { useTz: false }).notNullable();
  });
}

export async function down(k: Knex): Promise<void> {
  await k.schema.dropTableIfExists("whatsapp_messages");
  await k.schema.dropTableIfExists("whatsapp_inbox");
}
