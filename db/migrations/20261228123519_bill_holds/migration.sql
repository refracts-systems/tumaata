-- owner: billing
-- reviewed: 2026-12-28
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a bill that differs from its order is posted, and its payment is held until the difference is gone or
--   approved (ADR-0260). Bills posted before have no hold.

CREATE TABLE "billing"."bill_holds" (
	"tenant_id" uuid,
	"invoice_id" uuid,
	"quantity_difference" numeric(24,2) NOT NULL,
	"price_difference" numeric(24,2) NOT NULL,
	"tolerance" numeric(24,2) NOT NULL,
	"similar_invoice_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	"released_by" text,
	CONSTRAINT "bill_holds_pkey" PRIMARY KEY("tenant_id","invoice_id"),
	CONSTRAINT "bill_holds_reason_check" CHECK ("quantity_difference" >= 0 and "price_difference" >= 0 and "tolerance" >= 0 and
        ("similar_invoice_id" is not null or
          "quantity_difference" + "price_difference" > "tolerance")),
	CONSTRAINT "bill_holds_released_check" CHECK (("released_at" is null) = ("released_by" is null) and
        coalesce("released_by" in ('arrival', 'credit'), true))
);
--> statement-breakpoint
CREATE TABLE "billing"."bill_tolerances" (
	"tenant_id" uuid,
	"legal_entity_id" uuid,
	"percent" numeric(5,2) NOT NULL,
	"amount" numeric(24,2) NOT NULL,
	"configured_by" text NOT NULL,
	"configured_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_tolerances_pkey" PRIMARY KEY("tenant_id","legal_entity_id"),
	CONSTRAINT "bill_tolerances_values_check" CHECK ("percent" between 0 and 100 and "amount" >= 0)
);
--> statement-breakpoint
CREATE INDEX "bill_holds_open_idx" ON "billing"."bill_holds" ("tenant_id") WHERE "released_at" is null;--> statement-breakpoint
ALTER TABLE "billing"."bill_holds" ADD CONSTRAINT "bill_holds_invoice_fkey" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "billing"."invoices"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "billing"."bill_holds" ADD CONSTRAINT "bill_holds_similar_invoice_fkey" FOREIGN KEY ("tenant_id","similar_invoice_id") REFERENCES "billing"."invoices"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "billing"."bill_tolerances" ADD CONSTRAINT "bill_tolerances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE FUNCTION billing.protect_bill_hold()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, billing
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.released_at IS NULL AND NEW.released_at IS NOT NULL
    AND (NEW.tenant_id, NEW.invoice_id, NEW.quantity_difference, NEW.price_difference, NEW.tolerance, NEW.created_at)
      = (OLD.tenant_id, OLD.invoice_id, OLD.quantity_difference, OLD.price_difference, OLD.tolerance, OLD.created_at)
    AND NEW.similar_invoice_id IS NOT DISTINCT FROM OLD.similar_invoice_id
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'billing_bill_hold_immutable',
    MESSAGE = 'the hold on a bill changes only once, when it ends';
END;
$$;--> statement-breakpoint
CREATE TRIGGER billing_bill_holds_immutable_trigger
BEFORE UPDATE OR DELETE ON billing.bill_holds
FOR EACH ROW EXECUTE FUNCTION billing.protect_bill_hold();
