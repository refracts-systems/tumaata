-- owners: billing, procurement, sales, settlement
-- reviewed: 2026-12-31
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: orders, quotations, deliveries, purchase orders, receipts, customer invoices, and payments are listed
-- per legal entity, the newest first, and filtered by the fields of their owner (ADR-0288). An index serves each. A
-- receipt keeps the legal entity of its orders, so that its list can be limited to it; the trigger
-- that keeps receipts as they are rests for that one update only.
ALTER TABLE "procurement"."purchase_receipts" ADD COLUMN "legal_entity_id" uuid;--> statement-breakpoint
ALTER TABLE "procurement"."purchase_receipts" DISABLE TRIGGER "purchase_receipt_immutability_trigger";--> statement-breakpoint
UPDATE "procurement"."purchase_receipts" AS receipt
SET "legal_entity_id" = orders."legal_entity_id"
FROM (
  SELECT DISTINCT ON (line."tenant_id", line."receipt_id")
    line."tenant_id", line."receipt_id",
    coalesce(purchase_order."legal_entity_id", supplier."legal_entity_id") AS "legal_entity_id"
  FROM "procurement"."purchase_receipt_lines" AS line
  INNER JOIN "procurement"."purchase_orders" AS purchase_order
    ON purchase_order."tenant_id" = line."tenant_id" AND purchase_order."id" = line."purchase_order_id"
  INNER JOIN "procurement"."supplier_accounts" AS supplier
    ON supplier."tenant_id" = purchase_order."tenant_id" AND supplier."id" = purchase_order."supplier_account_id"
  ORDER BY line."tenant_id", line."receipt_id", line."id"
) AS orders
WHERE orders."tenant_id" = receipt."tenant_id" AND orders."receipt_id" = receipt."id";--> statement-breakpoint
ALTER TABLE "procurement"."purchase_receipts" ENABLE TRIGGER "purchase_receipt_immutability_trigger";--> statement-breakpoint
CREATE INDEX "deliveries_list_newest_idx" ON "sales"."deliveries" ("tenant_id","legal_entity_id","delivery_date","id");--> statement-breakpoint
CREATE INDEX "deliveries_list_warehouse_idx" ON "sales"."deliveries" ("tenant_id","legal_entity_id","warehouse_id");--> statement-breakpoint
CREATE INDEX "deliveries_list_search_idx" ON "sales"."deliveries" USING gin (system.search_vector(coalesce("number", '')));--> statement-breakpoint
CREATE INDEX "invoices_customer_idx" ON "billing"."invoices" ("tenant_id","legal_entity_id","invoice_date","id") WHERE "kind" = 'customer_invoice';--> statement-breakpoint
CREATE INDEX "invoices_customer_open_idx" ON "billing"."invoices" ("tenant_id","legal_entity_id","invoice_date","id") WHERE "kind" = 'customer_invoice' and "open_amount" > 0;--> statement-breakpoint
CREATE INDEX "invoices_customer_due_idx" ON "billing"."invoices" ("tenant_id","legal_entity_id","due_date") WHERE "kind" = 'customer_invoice';--> statement-breakpoint
CREATE INDEX "invoices_customer_total_idx" ON "billing"."invoices" ("tenant_id","legal_entity_id","total") WHERE "kind" = 'customer_invoice';--> statement-breakpoint
CREATE INDEX "invoices_customer_search_idx" ON "billing"."invoices" USING gin (system.search_vector(("number" || ' ' || coalesce("supplier_reference", '')))) WHERE "kind" = 'customer_invoice';--> statement-breakpoint
CREATE INDEX "order_lines_product_idx" ON "sales"."order_lines" ("tenant_id","item_id","quantity");--> statement-breakpoint
CREATE INDEX "orders_list_newest_idx" ON "sales"."orders" ("tenant_id","legal_entity_id","created_at","id");--> statement-breakpoint
CREATE INDEX "orders_list_status_idx" ON "sales"."orders" ("tenant_id","legal_entity_id","status","created_at","id");--> statement-breakpoint
CREATE INDEX "orders_list_customer_idx" ON "sales"."orders" ("tenant_id","legal_entity_id","customer_id");--> statement-breakpoint
CREATE INDEX "orders_list_confirmed_idx" ON "sales"."orders" ("tenant_id","legal_entity_id","confirmed_at");--> statement-breakpoint
CREATE INDEX "orders_list_total_idx" ON "sales"."orders" ("tenant_id","legal_entity_id","total");--> statement-breakpoint
CREATE INDEX "orders_list_search_idx" ON "sales"."orders" USING gin (system.search_vector(coalesce("number", '')));--> statement-breakpoint
CREATE INDEX "payments_list_newest_idx" ON "settlement"."payments" ("tenant_id","legal_entity_id","payment_date","id");--> statement-breakpoint
CREATE INDEX "payments_list_party_idx" ON "settlement"."payments" ("tenant_id","legal_entity_id","party_id");--> statement-breakpoint
CREATE INDEX "payments_list_amount_idx" ON "settlement"."payments" ("tenant_id","legal_entity_id","amount");--> statement-breakpoint
CREATE INDEX "payments_list_search_idx" ON "settlement"."payments" USING gin (system.search_vector(coalesce("number", '')));--> statement-breakpoint
CREATE INDEX "payments_list_rest_idx" ON "settlement"."payments" ("tenant_id","legal_entity_id","unallocated_amount") WHERE "unallocated_amount" > 0;--> statement-breakpoint
CREATE INDEX "purchase_order_lines_product_idx" ON "procurement"."purchase_order_lines" ("tenant_id","item_id","quantity");--> statement-breakpoint
CREATE INDEX "purchase_orders_list_newest_idx" ON "procurement"."purchase_orders" ("tenant_id","legal_entity_id","created_at","id");--> statement-breakpoint
CREATE INDEX "purchase_orders_list_status_idx" ON "procurement"."purchase_orders" ("tenant_id","legal_entity_id","status","created_at","id");--> statement-breakpoint
CREATE INDEX "purchase_orders_list_supplier_idx" ON "procurement"."purchase_orders" ("tenant_id","legal_entity_id","supplier_account_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_list_confirmed_idx" ON "procurement"."purchase_orders" ("tenant_id","legal_entity_id","confirmed_at");--> statement-breakpoint
CREATE INDEX "purchase_orders_list_total_idx" ON "procurement"."purchase_orders" ("tenant_id","legal_entity_id","total");--> statement-breakpoint
CREATE INDEX "purchase_orders_list_search_idx" ON "procurement"."purchase_orders" USING gin (system.search_vector(coalesce("number", '')));--> statement-breakpoint
CREATE INDEX "purchase_receipt_lines_product_idx" ON "procurement"."purchase_receipt_lines" ("tenant_id","item_id","quantity");--> statement-breakpoint
CREATE INDEX "purchase_receipts_list_newest_idx" ON "procurement"."purchase_receipts" ("tenant_id","legal_entity_id","received_at","id");--> statement-breakpoint
CREATE INDEX "purchase_receipts_list_warehouse_idx" ON "procurement"."purchase_receipts" ("tenant_id","legal_entity_id","warehouse_id");--> statement-breakpoint
CREATE INDEX "purchase_receipts_list_received_on_idx" ON "procurement"."purchase_receipts" ("tenant_id","legal_entity_id","received_on");--> statement-breakpoint
CREATE INDEX "purchase_receipts_list_search_idx" ON "procurement"."purchase_receipts" USING gin (system.search_vector(coalesce("number", '')));--> statement-breakpoint
CREATE INDEX "quotation_lines_product_idx" ON "sales"."quotation_lines" ("tenant_id","product_id","quantity");--> statement-breakpoint
CREATE INDEX "quotations_list_newest_idx" ON "sales"."quotations" ("tenant_id","legal_entity_id","created_at","id");--> statement-breakpoint
CREATE INDEX "quotations_list_status_idx" ON "sales"."quotations" ("tenant_id","legal_entity_id","status","created_at","id");--> statement-breakpoint
CREATE INDEX "quotations_list_customer_idx" ON "sales"."quotations" ("tenant_id","legal_entity_id","customer_id");--> statement-breakpoint
CREATE INDEX "quotations_list_valid_idx" ON "sales"."quotations" ("tenant_id","legal_entity_id","valid_until");--> statement-breakpoint
CREATE INDEX "quotations_list_total_idx" ON "sales"."quotations" ("tenant_id","legal_entity_id","total");--> statement-breakpoint
CREATE INDEX "quotations_list_search_idx" ON "sales"."quotations" USING gin (system.search_vector(coalesce("number", '')));--> statement-breakpoint
ALTER TABLE "procurement"."purchase_receipts" ADD CONSTRAINT "purchase_receipts_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");