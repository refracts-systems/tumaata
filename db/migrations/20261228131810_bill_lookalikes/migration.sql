-- owner: billing
-- reviewed: 2026-12-28
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a legal entity chooses what happens with a bill that looks like another (ADR-0261). What was found stays
--   as evidence, and so does every change of the rules. Holds from before get the bill they looked like.

CREATE TABLE "billing"."bill_lookalike_rules" (
	"id" uuid PRIMARY KEY,
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"same_number" text NOT NULL,
	"other_writing" text NOT NULL,
	"one_character" text NOT NULL,
	"same_day_total" text NOT NULL,
	"configured_by" text NOT NULL,
	"configured_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_lookalike_rules_values_check" CHECK ("same_number" in ('hold', 'refuse') and
        "other_writing" in ('warn', 'hold', 'refuse') and
        "one_character" in ('warn', 'hold', 'refuse') and
        "same_day_total" in ('warn', 'hold', 'refuse'))
);
--> statement-breakpoint
CREATE TABLE "billing"."bill_lookalikes" (
	"tenant_id" uuid,
	"invoice_id" uuid,
	"earlier_invoice_id" uuid,
	"kind" text NOT NULL,
	"action" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_lookalikes_pkey" PRIMARY KEY("tenant_id","invoice_id","earlier_invoice_id"),
	CONSTRAINT "bill_lookalikes_values_check" CHECK ("kind" in ('same_number', 'other_writing', 'one_character', 'same_day_total') and
        "action" in ('warn', 'hold') and ("kind" <> 'same_number' or "action" = 'hold'))
);
--> statement-breakpoint
ALTER TABLE "billing"."supplier_references" DROP CONSTRAINT "supplier_references_invoice_key";--> statement-breakpoint
ALTER TABLE "billing"."supplier_references" ADD COLUMN "repeated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "billing"."supplier_references" DROP CONSTRAINT "supplier_references_pkey";--> statement-breakpoint
ALTER TABLE "billing"."supplier_references" ADD PRIMARY KEY ("tenant_id","invoice_id");--> statement-breakpoint
CREATE INDEX "bill_lookalike_rules_latest_idx" ON "billing"."bill_lookalike_rules" ("tenant_id","legal_entity_id","id");--> statement-breakpoint
CREATE INDEX "bill_lookalikes_earlier_idx" ON "billing"."bill_lookalikes" ("tenant_id","earlier_invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_references_number_key" ON "billing"."supplier_references" ("tenant_id","legal_entity_id","party_id","reference_key") WHERE not "repeated";--> statement-breakpoint
ALTER TABLE "billing"."bill_lookalike_rules" ADD CONSTRAINT "bill_lookalike_rules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id");--> statement-breakpoint
ALTER TABLE "billing"."bill_lookalikes" ADD CONSTRAINT "bill_lookalikes_invoice_fkey" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "billing"."invoices"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "billing"."bill_lookalikes" ADD CONSTRAINT "bill_lookalikes_earlier_invoice_fkey" FOREIGN KEY ("tenant_id","earlier_invoice_id") REFERENCES "billing"."invoices"("tenant_id","id");--> statement-breakpoint
INSERT INTO "billing"."bill_lookalikes" ("tenant_id", "invoice_id", "earlier_invoice_id", "kind", "action", "created_at")
SELECT hold.tenant_id, hold.invoice_id, hold.similar_invoice_id,
  CASE WHEN number.loose_key = earlier.loose_key THEN 'other_writing' ELSE 'one_character' END,
  'hold', hold.created_at
FROM "billing"."bill_holds" hold
LEFT JOIN "billing"."supplier_references" number
  ON number.tenant_id = hold.tenant_id AND number.invoice_id = hold.invoice_id
LEFT JOIN "billing"."supplier_references" earlier
  ON earlier.tenant_id = hold.tenant_id AND earlier.invoice_id = hold.similar_invoice_id
WHERE hold.similar_invoice_id IS NOT NULL;--> statement-breakpoint
CREATE FUNCTION billing.protect_bill_lookalike()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, billing
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'billing_' || TG_ARGV[0] || '_immutable',
    MESSAGE = 'what a bill looked like, and what was allowed then, is never changed';
END;
$$;--> statement-breakpoint
CREATE TRIGGER billing_bill_lookalikes_immutable_trigger
BEFORE UPDATE OR DELETE ON billing.bill_lookalikes
FOR EACH ROW EXECUTE FUNCTION billing.protect_bill_lookalike('bill_lookalike');--> statement-breakpoint
CREATE TRIGGER billing_bill_lookalike_rules_immutable_trigger
BEFORE UPDATE OR DELETE ON billing.bill_lookalike_rules
FOR EACH ROW EXECUTE FUNCTION billing.protect_bill_lookalike('bill_lookalike_rule');
