-- owners: billing, settlement
-- reviewed: 2026-12-31
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a supplier bill keeps its own due date, so that a list can filter by it and a later change of the payment terms
-- does not move it (ADR-0289, BIL-BILL-8). The bills that exist get the date that was counted for them until now: the bill date
-- plus the days of the supplier's present terms. The protecting triggers rest for that one update only, and the total and the
-- open amount do not change.
ALTER TABLE "billing"."invoices" DISABLE TRIGGER "billing_invoices_immutable_trigger";--> statement-breakpoint
ALTER TABLE "billing"."invoices" DISABLE TRIGGER "invoice_issuance_facts_immutable_trigger";--> statement-breakpoint
ALTER TABLE "billing"."invoices" DISABLE TRIGGER "billing_invoice_open_amount_trigger";--> statement-breakpoint
ALTER TABLE "billing"."invoices" DROP CONSTRAINT "invoices_issued_snapshot_check";--> statement-breakpoint
UPDATE "billing"."invoices" AS "bill"
SET "due_date" = "bill"."invoice_date" + coalesce((
	SELECT "term"."net_days"
	FROM "settlement"."party_payment_terms" AS "assigned"
	JOIN "settlement"."payment_terms" AS "term"
		ON "term"."tenant_id" = "assigned"."tenant_id" AND "term"."id" = "assigned"."payment_term_id"
	WHERE "assigned"."tenant_id" = "bill"."tenant_id"
		AND "assigned"."party_id" = "bill"."party_id"
		AND "assigned"."side" = 'payable'
), 0)
WHERE "bill"."kind" = 'supplier_bill' AND "bill"."due_date" IS NULL;--> statement-breakpoint
ALTER TABLE "billing"."invoices" ADD CONSTRAINT "invoices_issued_snapshot_check" CHECK ("opened_on" is not null or ("issued_snapshot" is null and case "kind"
          when 'supplier_bill' then ("due_date" >= "invoice_date") is true
          else "due_date" is null end) or
        ("issued_snapshot" is not null and "due_date" is not null
          and "kind" = 'customer_invoice' and "due_date" >= "invoice_date"
          and ("issued_snapshot"->>'schemaVersion' = '2'
            and "issued_snapshot"->>'tenantId' = "tenant_id"::text
            and "issued_snapshot" #>> '{source,id}' = "id"::text
            and "issued_snapshot" #>> '{payload,originalTerms,dueDate}' = "due_date"::text) is true));--> statement-breakpoint
ALTER TABLE "billing"."invoices" ENABLE TRIGGER "billing_invoices_immutable_trigger";--> statement-breakpoint
ALTER TABLE "billing"."invoices" ENABLE TRIGGER "invoice_issuance_facts_immutable_trigger";--> statement-breakpoint
ALTER TABLE "billing"."invoices" ENABLE TRIGGER "billing_invoice_open_amount_trigger";--> statement-breakpoint
CREATE INDEX "invoices_bills_due_idx" ON "billing"."invoices" ("tenant_id","legal_entity_id","due_date") WHERE "kind" = 'supplier_bill';
