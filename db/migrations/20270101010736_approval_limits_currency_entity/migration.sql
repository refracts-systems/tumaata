-- owners: approvals
-- reviewed: 2027-01-01
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a limit says its currency and may belong to one legal entity, and a request keeps the amount, currency, and
-- rate it was submitted with (ADR-0302). The update names the currency of existing limits where every legal entity of the
-- tenant has the same one; elsewhere they keep meaning the base currency of each document's legal entity.
ALTER TABLE "approvals"."approval_policy_steps" DROP CONSTRAINT "approval_policy_steps_pkey";--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_drafts" ADD COLUMN "legal_entity_id" uuid;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_steps" ADD COLUMN "legal_entity_id" uuid;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_steps" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD COLUMN "document_amount" numeric(24,2);--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD COLUMN "document_currency" text;--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD COLUMN "exchange_rate" numeric(28,10);--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD COLUMN "rate_date" date;--> statement-breakpoint
DROP INDEX "approvals"."approval_policy_drafts_open_key";--> statement-breakpoint
CREATE UNIQUE INDEX "approval_policy_drafts_open_key" ON "approvals"."approval_policy_drafts" ("tenant_id","subject_type") WHERE "closed_at" is null and "legal_entity_id" is null;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_steps" ADD CONSTRAINT "approval_policy_steps_table_key" UNIQUE NULLS NOT DISTINCT("tenant_id","subject_type","legal_entity_id","step_number");--> statement-breakpoint
CREATE UNIQUE INDEX "approval_policy_drafts_entity_open_key" ON "approvals"."approval_policy_drafts" ("tenant_id","subject_type","legal_entity_id") WHERE "closed_at" is null and "legal_entity_id" is not null;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_steps" ADD CONSTRAINT "approval_policy_steps_currency_check" CHECK ("currency" is null or ("currency" ~ '^[A-Z]{3}$' and "above" is not null));--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD CONSTRAINT "approval_requests_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD CONSTRAINT "approval_requests_conversion_check" CHECK (num_nulls("document_amount", "document_currency", "exchange_rate", "rate_date") = 4 or
      (num_nulls("currency", "document_amount", "document_currency", "exchange_rate", "rate_date") = 0
      and "document_currency" ~ '^[A-Z]{3}$' and "document_currency" <> "currency"
      and "document_amount" >= 0 and "exchange_rate" > 0));--> statement-breakpoint
UPDATE "approvals"."approval_policy_steps" AS step
SET "currency" = known."currency"
FROM (
  SELECT "tenant_id", min("base_currency") AS "currency"
  FROM "accounting"."legal_entity_accounting_configurations"
  GROUP BY "tenant_id"
  HAVING count(DISTINCT "base_currency") = 1
) AS known
WHERE known."tenant_id" = step."tenant_id" AND step."above" IS NOT NULL;
