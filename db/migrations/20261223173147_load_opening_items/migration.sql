-- owners: billing, onboarding
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a receivable or payable of the previous system is loaded with its own number and dates
--   and marked with the cutover date (ADR-0117). Its number does not take part in the numbering of
--   issued documents, so it is unique per party instead. Existing documents have no cutover date,
--   and every rule they had still holds for them.

ALTER TYPE "onboarding"."import_object_kind" ADD VALUE 'open_item';--> statement-breakpoint
ALTER TABLE "billing"."invoices" DROP CONSTRAINT "invoices_legal_entity_kind_number_key";--> statement-breakpoint
ALTER TABLE "billing"."invoices" ADD COLUMN "opened_on" date;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_legal_entity_kind_number_key" ON "billing"."invoices" ("tenant_id","legal_entity_id","kind","number") WHERE "opened_on" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_opening_item_key" ON "billing"."invoices" ("tenant_id","legal_entity_id","kind","party_id","number") WHERE "opened_on" is not null;--> statement-breakpoint
ALTER TABLE "billing"."invoices" ADD CONSTRAINT "invoices_opening_item_check" CHECK ("opened_on" is null or ("invoice_date" <= "opened_on" and
        "issued_snapshot" is null and "credited_invoice_id" is null and
        "source_id" is null and "tax_total" = 0 and "total" > 0 and
        ("due_date" is null) = ("kind" in ('customer_credit_note', 'supplier_credit_note')) and
        ("due_date" is null or "due_date" >= "invoice_date")));--> statement-breakpoint
ALTER TABLE "billing"."invoices" DROP CONSTRAINT "invoices_issued_snapshot_check", ADD CONSTRAINT "invoices_issued_snapshot_check" CHECK ("opened_on" is not null or ("issued_snapshot" is null and "due_date" is null) or
        ("issued_snapshot" is not null and "due_date" is not null
          and "kind" = 'customer_invoice' and "due_date" >= "invoice_date"
          and ("issued_snapshot"->>'schemaVersion' = '2'
            and "issued_snapshot"->>'tenantId' = "tenant_id"::text
            and "issued_snapshot" #>> '{source,id}' = "id"::text
            and "issued_snapshot" #>> '{payload,originalTerms,dueDate}' = "due_date"::text) is true));--> statement-breakpoint
ALTER TABLE "billing"."invoices" DROP CONSTRAINT "invoices_credit_reference_check", ADD CONSTRAINT "invoices_credit_reference_check" CHECK ("opened_on" is not null or ("kind" in ('customer_credit_note', 'supplier_credit_note')) = ("credited_invoice_id" is not null));
