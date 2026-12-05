import type { Knex } from "knex";

/** Manufacturer / marketing company of each product. Additive only (nullable column). */
export async function up(k: Knex): Promise<void> {
  await k.schema.alterTable("drugs", (t) => { t.string("manufacturer", 200); });
}
export async function down(k: Knex): Promise<void> {
  await k.schema.alterTable("drugs", (t) => { t.dropColumn("manufacturer"); });
}
