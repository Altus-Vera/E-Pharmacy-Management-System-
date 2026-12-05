import type { Knex } from "knex";

/**
 * Full schema, matching the former SQL Server database column for column (snake_case everywhere).
 * Timestamps are UTC (timestamp without time zone); enum-like columns keep the stored values used before
 * (e.g. "SystemAdministrator", "PartiallyReceived") and are guarded by CHECK constraints.
 */
export async function up(k: Knex): Promise<void> {
  const ts = (t: Knex.CreateTableBuilder, ...cols: string[]) => cols.forEach((c) => t.timestamp(c, { useTz: false }).notNullable().defaultTo(k.raw("(now() at time zone 'utc')")));

  await k.schema.createTable("users", (t) => {
    t.increments("id");
    t.string("name", 150).notNullable();
    t.string("nic", 20).notNullable().unique();
    t.string("user_type", 30).notNullable();
    t.text("address");
    t.string("contact_number", 20);
    t.string("username", 100).notNullable().unique();
    t.string("hashed_password", 255).notNullable();
    t.text("remarks");
    t.boolean("is_active").notNullable().defaultTo(true);
    t.integer("failed_login_attempts").notNullable().defaultTo(0);
    t.timestamp("locked_until", { useTz: false });
    t.timestamp("last_login_at", { useTz: false });
    t.integer("created_by_user_id");
    ts(t, "created_at", "updated_at");
  });
  await k.raw(`ALTER TABLE users ADD CONSTRAINT users_type_chk CHECK (user_type IN ('Pharmacist','StockManager','PharmacyManager','SystemAdministrator'))`);

  await k.schema.createTable("drug_categories", (t) => {
    t.increments("id"); t.string("name", 100).notNullable(); t.text("description"); ts(t, "created_at", "updated_at");
  });
  await k.schema.createTable("suppliers", (t) => {
    t.increments("id"); t.string("name", 200).notNullable(); t.text("address"); t.string("contact_number", 20); t.text("special_remarks");
    ts(t, "created_at", "updated_at");
  });

  await k.schema.createTable("drugs", (t) => {
    t.increments("id");
    t.string("item_code", 50).notNullable().unique();
    t.string("brand_name", 200).notNullable();
    t.string("generic_name", 200).notNullable();
    t.string("active_ingredient", 200);
    t.text("description");
    t.string("strength", 50);
    t.string("dosage_form", 20).notNullable();
    t.string("storage_requirements", 300);
    t.string("batch_number", 100);
    t.date("manufactured_date");
    t.date("expiry_date");
    t.decimal("unit_price", 10, 2).notNullable();
    t.decimal("discount", 5, 2).notNullable().defaultTo(0);
    t.integer("quantity").notNullable().defaultTo(0);
    t.integer("pack_size");
    t.string("base_unit", 20).notNullable().defaultTo("unit");
    t.integer("units_per_strip");
    t.string("sell_mode", 10).notNullable().defaultTo("loose");
    t.string("non_loose_reason", 200);
    t.integer("min_loose_qty");
    t.string("dose_unit", 20);
    t.decimal("content_per_unit", 10, 2);
    t.decimal("default_dose", 8, 2);
    t.string("default_frequency", 20);
    t.integer("max_days");
    t.integer("min_days");
    t.integer("low_stock_threshold").notNullable().defaultTo(10);
    t.integer("reorder_level").notNullable().defaultTo(10);
    t.boolean("is_prescription_only").notNullable().defaultTo(false);
    t.boolean("is_otc").notNullable().defaultTo(true);
    t.boolean("is_high_alert").notNullable().defaultTo(false);
    t.boolean("is_narcotic").notNullable().defaultTo(false);
    t.boolean("is_active").notNullable().defaultTo(true);
    t.integer("category_id").references("id").inTable("drug_categories").onDelete("SET NULL").index();
    t.integer("supplier_id").references("id").inTable("suppliers").onDelete("SET NULL").index();
    ts(t, "created_at", "updated_at");
  });
  await k.raw(`ALTER TABLE drugs ADD CONSTRAINT drugs_form_chk CHECK (dosage_form IN ('Syrup','Tablet','Capsule','Vial','Other')),
    ADD CONSTRAINT drugs_sell_mode_chk CHECK (sell_mode IN ('loose','strip','pack'))`);

  await k.schema.createTable("drug_batches", (t) => {
    t.increments("id");
    t.integer("drug_id").notNullable().references("id").inTable("drugs").onDelete("CASCADE");
    t.string("batch_number", 50);
    t.date("manufactured_date");
    t.date("expiry_date");
    t.integer("quantity_received").notNullable();
    t.integer("quantity_remaining").notNullable();
    t.decimal("unit_cost", 10, 2);
    t.decimal("selling_price", 10, 2).notNullable();
    t.decimal("pack_selling_price", 10, 2);
    t.timestamp("received_at", { useTz: false }).notNullable();
    t.string("source", 20).notNullable().defaultTo("GRN");
    t.integer("goods_receipt_item_id");
    ts(t, "created_at", "updated_at");
    t.index(["drug_id", "received_at"]);
  });
  await k.raw(`ALTER TABLE drug_batches ADD CONSTRAINT drug_batches_qty_chk CHECK (quantity_remaining >= 0)`);

  await k.schema.createTable("frequency_codes", (t) => {
    t.increments("id"); t.string("code", 20).notNullable().unique(); t.string("description", 100).notNullable();
    t.decimal("times_per_day", 5, 2); t.integer("sort_order").notNullable().defaultTo(100); t.boolean("is_active").notNullable().defaultTo(true);
    ts(t, "created_at", "updated_at");
  });

  await k.schema.createTable("customers", (t) => {
    t.increments("id"); t.string("name", 150).notNullable(); t.string("contact_number", 20).notNullable().index();
    t.string("email", 150); t.text("address"); t.date("dob"); t.string("gender", 10);
    t.decimal("loyalty_points", 10, 2).notNullable().defaultTo(0); t.decimal("discount_rate", 5, 2).notNullable().defaultTo(0);
    t.text("clinical_remarks"); t.boolean("is_active").notNullable().defaultTo(true); ts(t, "created_at", "updated_at");
  });
  await k.schema.createTable("doctors", (t) => {
    t.increments("id"); t.string("name", 150).notNullable(); t.string("specialization", 100); t.string("contact_number", 20); t.text("address");
    t.boolean("is_active").notNullable().defaultTo(true); ts(t, "created_at", "updated_at");
    t.decimal("discount_rate", 5, 2).notNullable().defaultTo(0); t.string("email", 150); t.string("hospital", 150); t.string("slmc_reg_no", 30).index();
  });
  await k.schema.createTable("prescriptions", (t) => {
    t.increments("id");
    t.integer("customer_id").notNullable().references("id").inTable("customers").index();
    t.integer("doctor_id").references("id").inTable("doctors").onDelete("SET NULL").index();
    t.date("issue_date").notNullable(); t.text("drug_details_text"); t.string("reproduce_type", 20).notNullable();
    t.integer("valid_days"); t.integer("valid_months"); t.string("scan_file_path", 500); t.boolean("is_active").notNullable().defaultTo(true);
    ts(t, "created_at", "updated_at");
  });

  await k.schema.createTable("shifts", (t) => {
    t.increments("id");
    t.string("shift_number", 40).notNullable().unique();
    t.integer("user_id").notNullable().references("id").inTable("users");
    t.string("terminal", 60);
    t.string("status", 20).notNullable();
    t.timestamp("opened_at", { useTz: false }).notNullable();
    t.decimal("opening_cash", 18, 2).notNullable();
    t.text("opening_notes");
    t.timestamp("closed_at", { useTz: false });
    t.integer("closed_by_user_id");
    t.decimal("counted_cash", 18, 2);
    t.text("closing_notes");
    t.integer("sales_count").notNullable().defaultTo(0);
    for (const c of ["gross_sales", "discount_total", "net_sales", "cash_sales", "card_sales", "other_sales"]) t.decimal(c, 18, 2).notNullable().defaultTo(0);
    t.integer("void_count").notNullable().defaultTo(0);
    t.decimal("void_total", 18, 2).notNullable().defaultTo(0);
    t.integer("return_count").notNullable().defaultTo(0);
    t.decimal("return_total", 18, 2).notNullable().defaultTo(0);
    t.integer("items_sold").notNullable().defaultTo(0);
    t.decimal("expected_cash", 18, 2).notNullable().defaultTo(0);
    t.decimal("cash_difference", 18, 2).notNullable().defaultTo(0);
    t.index(["user_id", "status"]);
  });
  await k.raw(`ALTER TABLE shifts ADD CONSTRAINT shifts_status_chk CHECK (status IN ('Open','Closed'))`);
  // at most one open shift per user, enforced by the database (no race between two tills)
  await k.raw(`CREATE UNIQUE INDEX shifts_one_open_per_user ON shifts (user_id) WHERE status = 'Open'`);

  await k.schema.createTable("invoices", (t) => {
    t.increments("id");
    t.string("invoice_number", 50).notNullable().unique();
    t.integer("customer_id").references("id").inTable("customers").onDelete("SET NULL").index();
    t.integer("doctor_id").references("id").inTable("doctors").onDelete("SET NULL").index();
    t.integer("prescription_id").references("id").inTable("prescriptions").onDelete("SET NULL").index();
    for (const c of ["subtotal", "discount_amount"]) t.decimal(c, 12, 2).notNullable().defaultTo(0);
    t.decimal("tax_rate", 5, 2).notNullable().defaultTo(0);
    for (const c of ["tax_amount", "total_amount"]) t.decimal(c, 12, 2).notNullable().defaultTo(0);
    t.string("payment_mode", 10).notNullable();
    t.string("status", 15).notNullable();
    t.text("notes");
    t.timestamp("cancelled_at", { useTz: false });
    t.text("cancellation_reason");
    t.integer("served_by_user_id");
    ts(t, "created_at", "updated_at");
    t.integer("loyalty_points_earned").notNullable().defaultTo(0);
    t.integer("verified_by_user_id");
    t.integer("shift_id").references("id").inTable("shifts").index();
    t.index(["created_at"]);
  });
  await k.raw(`ALTER TABLE invoices ADD CONSTRAINT invoices_mode_chk CHECK (payment_mode IN ('Cash','Card','Other')),
    ADD CONSTRAINT invoices_status_chk CHECK (status IN ('Completed','Cancelled'))`);

  await k.schema.createTable("invoice_items", (t) => {
    t.increments("id");
    t.integer("invoice_id").notNullable().references("id").inTable("invoices").onDelete("CASCADE").index();
    t.integer("drug_id").notNullable().references("id").inTable("drugs").index();
    t.integer("quantity").notNullable();
    t.decimal("unit_price", 10, 2).notNullable();
    t.decimal("discount_rate", 5, 2).notNullable().defaultTo(0);
    t.decimal("discount_amount", 10, 2).notNullable().defaultTo(0);
    t.decimal("line_total", 12, 2).notNullable();
    t.integer("drug_batch_id");
    t.integer("days");
    t.string("directions", 200);
    t.decimal("dose", 8, 2);
    t.string("frequency_code", 20);
    t.string("sale_unit", 10).notNullable().defaultTo("unit");
    t.integer("units_per_sale_unit").notNullable().defaultTo(1);
  });

  await k.schema.createTable("bill_prescriptions", (t) => {
    t.increments("id");
    t.integer("invoice_id").notNullable().unique().references("id").inTable("invoices");
    t.date("queue_date").notNullable();
    t.integer("queue_number").notNullable();
    t.string("files", 1000).notNullable();
    t.string("note", 300);
    t.integer("uploaded_by_user_id");
    t.integer("shift_id");
    t.timestamp("created_at", { useTz: false }).notNullable();
    t.unique(["queue_date", "queue_number"]);
  });

  await k.schema.createTable("purchase_orders", (t) => {
    t.increments("id"); t.string("order_number", 50).notNullable().unique();
    t.integer("supplier_id").notNullable().references("id").inTable("suppliers").index();
    t.date("order_date").notNullable(); t.date("expected_delivery_date"); t.date("received_date");
    t.string("status", 25).notNullable(); t.text("remarks"); t.integer("created_by_user_id"); ts(t, "created_at", "updated_at");
  });
  await k.raw(`ALTER TABLE purchase_orders ADD CONSTRAINT po_status_chk CHECK (status IN ('Draft','Submitted','PartiallyReceived','Received','Cancelled'))`);
  await k.schema.createTable("purchase_order_items", (t) => {
    t.increments("id");
    t.integer("purchase_order_id").notNullable().references("id").inTable("purchase_orders").onDelete("CASCADE").index();
    t.integer("drug_id").notNullable().references("id").inTable("drugs").index();
    t.integer("quantity_ordered").notNullable(); t.integer("quantity_received").notNullable().defaultTo(0); t.decimal("unit_cost", 10, 2).notNullable();
  });
  await k.schema.createTable("goods_receipts", (t) => {
    t.increments("id"); t.string("grn_number", 50).notNullable().unique();
    t.integer("purchase_order_id").references("id").inTable("purchase_orders").onDelete("SET NULL").index();
    t.integer("supplier_id").notNullable().references("id").inTable("suppliers").index();
    t.date("received_date").notNullable(); t.text("notes"); t.integer("received_by_user_id"); ts(t, "created_at", "updated_at");
  });
  await k.schema.createTable("goods_receipt_items", (t) => {
    t.increments("id");
    t.integer("goods_receipt_id").notNullable().references("id").inTable("goods_receipts").onDelete("CASCADE").index();
    t.integer("drug_id").notNullable().references("id").inTable("drugs").index();
    t.integer("quantity_received").notNullable(); t.decimal("unit_cost", 10, 2).notNullable(); t.boolean("is_free_goods").notNullable().defaultTo(false);
    t.string("batch_number", 50); t.integer("drug_batch_id"); t.date("expiry_date"); t.decimal("selling_price", 10, 2); t.decimal("pack_selling_price", 10, 2);
  });
  await k.schema.createTable("purchase_invoices", (t) => {
    t.increments("id"); t.string("invoice_number", 50).notNullable();
    t.integer("supplier_id").notNullable().references("id").inTable("suppliers").index();
    t.integer("goods_receipt_id").references("id").inTable("goods_receipts").onDelete("SET NULL").index();
    t.date("invoice_date").notNullable(); t.decimal("total_amount", 12, 2).notNullable(); t.boolean("is_paid").notNullable().defaultTo(false);
    t.timestamp("paid_at", { useTz: false }); t.text("notes"); ts(t, "created_at", "updated_at");
  });
  await k.schema.createTable("purchase_requisitions", (t) => {
    t.increments("id"); t.string("requisition_number", 50).notNullable();
    t.integer("drug_id").notNullable().references("id").inTable("drugs").index();
    t.integer("quantity_requested").notNullable(); t.text("notes"); t.string("status", 20).notNullable().defaultTo("pending");
    t.integer("requested_by_user_id"); t.integer("approved_by_user_id"); t.timestamp("approved_at", { useTz: false }); ts(t, "created_at", "updated_at");
  });

  await k.schema.createTable("stock_movements", (t) => {
    t.increments("id"); t.integer("drug_id").notNullable().references("id").inTable("drugs").index();
    t.string("movement_type", 20).notNullable(); t.integer("quantity").notNullable(); t.decimal("unit_cost", 10, 2);
    t.string("reference_type", 20).notNullable(); t.integer("reference_id"); t.text("notes"); t.integer("performed_by_user_id");
    t.timestamp("created_at", { useTz: false }).notNullable().defaultTo(k.raw("(now() at time zone 'utc')")).index();
  });
  await k.schema.createTable("stock_locations", (t) => {
    t.increments("id"); t.string("name", 100).notNullable(); t.text("description"); t.boolean("is_active").notNullable().defaultTo(true); ts(t, "created_at", "updated_at");
  });
  await k.schema.createTable("units_of_measure", (t) => {
    t.increments("id"); t.string("name", 50).notNullable(); t.string("abbreviation", 10); t.boolean("is_active").notNullable().defaultTo(true); ts(t, "created_at", "updated_at");
  });
  await k.schema.createTable("price_adjustments", (t) => {
    t.increments("id"); t.integer("drug_id").notNullable().references("id").inTable("drugs").index();
    t.decimal("old_price", 10, 2).notNullable(); t.decimal("new_price", 10, 2).notNullable(); t.text("reason"); t.integer("adjusted_by_user_id");
    t.timestamp("created_at", { useTz: false }).notNullable().defaultTo(k.raw("(now() at time zone 'utc')"));
  });
  await k.schema.createTable("sales_returns", (t) => {
    t.increments("id"); t.string("return_number", 50).notNullable();
    t.integer("invoice_id").notNullable().references("id").inTable("invoices").index();
    t.integer("drug_id").notNullable().references("id").inTable("drugs").index();
    t.integer("quantity").notNullable(); t.decimal("refund_amount", 12, 2).notNullable();
    t.string("reason", 20).notNullable(); t.string("status", 10).notNullable(); t.text("notes"); t.integer("processed_by_user_id");
    ts(t, "created_at", "updated_at"); t.integer("shift_id").references("id").inTable("shifts").index();
  });
  await k.raw(`ALTER TABLE sales_returns ADD CONSTRAINT sr_reason_chk CHECK (reason IN ('Damaged','Expired','WrongItem','PatientRefusal','Other')),
    ADD CONSTRAINT sr_status_chk CHECK (status IN ('Pending','Approved','Rejected'))`);
  await k.schema.createTable("stock_adjustments", (t) => {
    t.increments("id"); t.string("adjustment_number", 50).notNullable();
    t.integer("drug_id").notNullable().references("id").inTable("drugs").index();
    t.integer("quantity").notNullable(); t.string("adjustment_type", 10).notNullable(); t.text("reason").notNullable(); t.integer("adjusted_by_user_id");
    ts(t, "created_at", "updated_at");
  });
  await k.schema.createTable("audit_logs", (t) => {
    t.increments("id"); t.integer("user_id").index(); t.string("action", 300).notNullable().index(); t.string("entity_type", 50).notNullable().index();
    t.integer("entity_id"); t.text("old_value"); t.text("new_value"); t.string("ip_address", 45);
    t.timestamp("created_at", { useTz: false }).notNullable().defaultTo(k.raw("(now() at time zone 'utc')")).index();
  });
  await k.schema.createTable("outlets", (t) => {
    t.increments("id"); t.string("name", 150).notNullable().unique(); t.string("code", 20).notNullable().unique(); t.text("address");
    t.string("contact_number", 20); t.string("manager_name", 100); t.boolean("is_active").notNullable().defaultTo(true);
    t.boolean("is_head_office").notNullable().defaultTo(false); ts(t, "created_at", "updated_at");
  });
  await k.schema.createTable("stock_transfers", (t) => {
    t.increments("id"); t.string("transfer_number", 20).notNullable().unique();
    t.integer("from_outlet_id").notNullable().references("id").inTable("outlets").index();
    t.integer("to_outlet_id").notNullable().references("id").inTable("outlets").index();
    t.integer("drug_id").notNullable().references("id").inTable("drugs").index();
    t.integer("quantity").notNullable(); t.text("notes"); t.string("status", 15).notNullable();
    t.integer("requested_by_user_id"); t.integer("approved_by_user_id"); ts(t, "created_at", "updated_at");
  });
  await k.schema.createTable("supplier_returns", (t) => {
    t.increments("id"); t.string("return_number", 50).notNullable();
    t.integer("supplier_id").notNullable().references("id").inTable("suppliers").index();
    t.integer("drug_id").notNullable().references("id").inTable("drugs").index();
    t.integer("quantity").notNullable(); t.decimal("unit_cost", 10, 2).notNullable(); t.text("reason"); t.integer("processed_by_user_id");
    ts(t, "created_at", "updated_at");
  });
}

export async function down(k: Knex): Promise<void> {
  for (const t of ["supplier_returns", "stock_transfers", "outlets", "audit_logs", "stock_adjustments", "sales_returns", "price_adjustments",
    "units_of_measure", "stock_locations", "stock_movements", "purchase_requisitions", "purchase_invoices", "goods_receipt_items", "goods_receipts",
    "purchase_order_items", "purchase_orders", "bill_prescriptions", "invoice_items", "invoices", "shifts", "prescriptions", "doctors", "customers",
    "frequency_codes", "drug_batches", "drugs", "suppliers", "drug_categories", "users"]) await k.schema.dropTableIfExists(t);
}
