-- owners: billing, custom_fields
-- reviewed: 2026-12-31
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: supplier bills get a list that filters by the fields Billing declares, by what is on their lines, and by a
-- company's own fields (ADR-0288). Every index serves one of those fields. A number and a date of a custom field are kept once
-- more as a number and a date, because the stored JSON text does not sort like them; the values that exist are copied.
ALTER TABLE "custom_fields"."custom_field_values" ADD COLUMN "number_value" numeric;--> statement-breakpoint
ALTER TABLE "custom_fields"."custom_field_values" ADD COLUMN "date_value" date;--> statement-breakpoint
UPDATE "custom_fields"."custom_field_values" AS "stored"
SET
	"number_value" = CASE WHEN "field"."kind" = 'number' THEN ("stored"."value" #>> '{}')::numeric END,
	"date_value" = CASE WHEN "field"."kind" = 'date' THEN ("stored"."value" #>> '{}')::date END
FROM "custom_fields"."custom_field_definitions" AS "field"
WHERE "field"."tenant_id" = "stored"."tenant_id"
	AND "field"."document_type" = "stored"."document_type"
	AND "field"."key" = "stored"."key"
	AND "field"."kind" IN ('number', 'date');--> statement-breakpoint
CREATE INDEX "custom_field_values_number_idx" ON "custom_fields"."custom_field_values" ("tenant_id","document_type","key","number_value") WHERE "number_value" is not null;--> statement-breakpoint
CREATE INDEX "custom_field_values_date_idx" ON "custom_fields"."custom_field_values" ("tenant_id","document_type","key","date_value") WHERE "date_value" is not null;--> statement-breakpoint
CREATE INDEX "invoice_lines_product_idx" ON "billing"."invoice_lines" ("tenant_id","product_id","quantity","invoice_id");--> statement-breakpoint
CREATE INDEX "invoices_bills_idx" ON "billing"."invoices" ("tenant_id","legal_entity_id","invoice_date","id") WHERE "kind" = 'supplier_bill';--> statement-breakpoint
CREATE INDEX "invoices_open_bills_idx" ON "billing"."invoices" ("tenant_id","legal_entity_id","invoice_date","id") WHERE "kind" = 'supplier_bill' and "open_amount" > 0;--> statement-breakpoint
CREATE INDEX "invoices_bills_total_idx" ON "billing"."invoices" ("tenant_id","legal_entity_id","total") WHERE "kind" = 'supplier_bill';--> statement-breakpoint
CREATE INDEX "invoices_bills_search_idx" ON "billing"."invoices" USING gin (system.search_vector(("number" || ' ' || coalesce("supplier_reference", '')))) WHERE "kind" = 'supplier_bill';
