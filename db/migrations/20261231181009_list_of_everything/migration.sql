-- owners: accounting, billing, inventory, list_views, party, procurement, product, sales
-- reviewed: 2027-01-01
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: customers, suppliers, products, journals, credit notes, returns, stock, and movements are listed like the
-- documents before them (ADR-0299). An index serves each order and the filters that can use one. A person keeps the
-- columns of a list next to the pinned views; either can be left as the list itself has it.
ALTER TABLE "list_views"."list_view_pins" ADD COLUMN "columns" jsonb;--> statement-breakpoint
ALTER TABLE "list_views"."list_view_pins" ALTER COLUMN "view_ids" DROP NOT NULL;--> statement-breakpoint
DROP INDEX "accounting"."journal_entries_ledger_idx";--> statement-breakpoint
CREATE INDEX "journal_entries_ledger_idx" ON "accounting"."journal_entries" ("tenant_id","legal_entity_id","posting_date","id");--> statement-breakpoint
CREATE INDEX "customer_returns_list_newest_idx" ON "sales"."customer_returns" ("tenant_id","legal_entity_id","requested_on","id");--> statement-breakpoint
CREATE INDEX "customer_returns_list_search_idx" ON "sales"."customer_returns" USING gin (system.search_vector(coalesce("number", '')));--> statement-breakpoint
CREATE INDEX "customers_list_name_idx" ON "sales"."customers" ("tenant_id","legal_entity_id","name","id");--> statement-breakpoint
CREATE INDEX "customers_list_group_idx" ON "sales"."customers" ("tenant_id","legal_entity_id","customer_group_id");--> statement-breakpoint
CREATE INDEX "invoices_credit_notes_idx" ON "billing"."invoices" ("tenant_id","legal_entity_id","kind","invoice_date","id") WHERE "kind" in ('customer_credit_note', 'supplier_credit_note');--> statement-breakpoint
CREATE INDEX "invoices_credit_notes_search_idx" ON "billing"."invoices" USING gin (system.search_vector(("number" || ' ' || coalesce("supplier_reference", '')))) WHERE "kind" in ('customer_credit_note', 'supplier_credit_note');--> statement-breakpoint
CREATE INDEX "items_list_name_idx" ON "inventory"."items" ("tenant_id","name","id");--> statement-breakpoint
CREATE INDEX "journal_entries_source_idx" ON "accounting"."journal_entries" ("tenant_id","legal_entity_id","source_type","posting_date");--> statement-breakpoint
CREATE INDEX "journal_entries_search_idx" ON "accounting"."journal_entries" USING gin (system.search_vector((coalesce("number", '') || ' ' || coalesce("description", ''))));--> statement-breakpoint
CREATE INDEX "journal_lines_entry_idx" ON "accounting"."journal_lines" ("tenant_id","entry_id");--> statement-breakpoint
CREATE INDEX "movements_list_newest_idx" ON "inventory"."movements" ("tenant_id","created_at","id");--> statement-breakpoint
CREATE INDEX "movements_list_warehouse_idx" ON "inventory"."movements" ("tenant_id","warehouse_id","created_at","id");--> statement-breakpoint
CREATE INDEX "movements_list_item_idx" ON "inventory"."movements" ("tenant_id","item_id","created_at","id");--> statement-breakpoint
CREATE INDEX "party_relationships_list_idx" ON "party"."party_relationships" ("tenant_id","legal_entity_id","kind","party_id");--> statement-breakpoint
CREATE INDEX "products_list_name_idx" ON "product"."products" ("tenant_id","name","id");--> statement-breakpoint
CREATE INDEX "products_list_category_idx" ON "product"."products" ("tenant_id","category");--> statement-breakpoint
CREATE INDEX "purchase_returns_list_newest_idx" ON "procurement"."purchase_returns" ("tenant_id","return_date","id");--> statement-breakpoint
CREATE INDEX "purchase_returns_list_search_idx" ON "procurement"."purchase_returns" USING gin (system.search_vector(coalesce("number", '')));--> statement-breakpoint
CREATE INDEX "stock_balances_item_idx" ON "inventory"."stock_balances" ("tenant_id","item_id","warehouse_id");--> statement-breakpoint
ALTER TABLE "list_views"."list_view_pins" ADD CONSTRAINT "list_view_pins_columns_check" CHECK ("columns" is null or jsonb_typeof("columns") = 'array');--> statement-breakpoint
ALTER TABLE "list_views"."list_view_pins" DROP CONSTRAINT "list_view_pins_view_ids_check", ADD CONSTRAINT "list_view_pins_view_ids_check" CHECK ("view_ids" is null or
        (jsonb_typeof("view_ids") = 'array' and jsonb_array_length("view_ids") <= 4));