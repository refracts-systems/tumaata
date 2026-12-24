-- owners: accounting, sales, settlement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0200 adds refunds, advances for an order with their own posting roles, and requests for an advance

CREATE TYPE "settlement"."payment_purpose" AS ENUM('settlement', 'advance', 'refund');--> statement-breakpoint
ALTER TYPE "accounting"."posting_role" ADD VALUE 'customer_advance';--> statement-breakpoint
ALTER TYPE "accounting"."posting_role" ADD VALUE 'supplier_advance';--> statement-breakpoint
CREATE TABLE "sales"."order_advance_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"amount" numeric(24,2) NOT NULL,
	"due_on" date NOT NULL,
	"holds_delivery" boolean NOT NULL,
	"requested_by" text NOT NULL,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_advance_requests_amount_check" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "settlement"."refund_claims" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"refund_id" uuid NOT NULL,
	"credit_note_id" uuid,
	"payment_id" uuid,
	"amount" numeric(24,2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refund_claims_credit_note_key" UNIQUE("tenant_id","refund_id","credit_note_id"),
	CONSTRAINT "refund_claims_payment_key" UNIQUE("tenant_id","refund_id","payment_id"),
	CONSTRAINT "refund_claims_check" CHECK ("amount" > 0 and num_nonnulls("credit_note_id", "payment_id") = 1
        and "payment_id" is distinct from "refund_id")
);
--> statement-breakpoint
ALTER TABLE "settlement"."payment_allocations" ADD COLUMN "journal_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "settlement"."payments" ADD COLUMN "purpose" "settlement"."payment_purpose" DEFAULT 'settlement'::"settlement"."payment_purpose" NOT NULL;--> statement-breakpoint
ALTER TABLE "settlement"."payments" ADD COLUMN "source_type" text;--> statement-breakpoint
ALTER TABLE "settlement"."payments" ADD COLUMN "source_id" uuid;--> statement-breakpoint
CREATE INDEX "order_advance_requests_order_idx" ON "sales"."order_advance_requests" ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "payments_source_idx" ON "settlement"."payments" ("tenant_id","source_type","source_id");--> statement-breakpoint
CREATE INDEX "refund_claims_payment_idx" ON "settlement"."refund_claims" ("tenant_id","payment_id");--> statement-breakpoint
ALTER TABLE "sales"."order_advance_requests" ADD CONSTRAINT "order_advance_requests_order_fkey" FOREIGN KEY ("tenant_id","order_id") REFERENCES "sales"."orders"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."refund_claims" ADD CONSTRAINT "refund_claims_refund_fkey" FOREIGN KEY ("tenant_id","refund_id") REFERENCES "settlement"."payments"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."refund_claims" ADD CONSTRAINT "refund_claims_credit_note_fkey" FOREIGN KEY ("tenant_id","credit_note_id") REFERENCES "billing"."invoices"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."refund_claims" ADD CONSTRAINT "refund_claims_paid_fkey" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "settlement"."payments"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."payments" ADD CONSTRAINT "payments_purpose_check" CHECK (("purpose" = 'advance') = ("source_type" is not null)
        and ("source_type" is null) = ("source_id" is null)
        and ("purpose" <> 'refund' or "unallocated_amount" = 0)
        and ("purpose" = 'settlement' or "withheld_amount" = 0));--> statement-breakpoint
CREATE FUNCTION settlement.assert_payment_balance(tenant uuid, payment uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, settlement
AS $$
DECLARE
  paid settlement.payments%ROWTYPE;
  settled numeric;
BEGIN
  SELECT * INTO paid FROM settlement.payments WHERE tenant_id = tenant AND id = payment;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- What documents took, what refunds gave back of it, and, for a refund, what it gave back itself.
  SELECT
    coalesce((SELECT sum(amount) FROM settlement.payment_allocations
      WHERE tenant_id = tenant AND payment_id = payment), 0)
    + coalesce((SELECT sum(amount) FROM settlement.refund_claims
      WHERE tenant_id = tenant AND payment_id = payment), 0)
    + coalesce((SELECT sum(amount) FROM settlement.refund_claims
      WHERE tenant_id = tenant AND refund_id = payment), 0)
  INTO settled;

  IF paid.unallocated_amount <> paid.amount - settled THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'settlement_unallocated_amount_check',
      MESSAGE = 'unallocated amount must equal the payment amount minus its allocations and refunds';
  END IF;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION settlement.assert_unallocated_amount()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, settlement
AS $$
BEGIN
  IF TG_TABLE_NAME = 'payments' THEN
    PERFORM settlement.assert_payment_balance(NEW.tenant_id, NEW.id);
  ELSIF TG_TABLE_NAME = 'refund_claims' THEN
    PERFORM settlement.assert_payment_balance(NEW.tenant_id, NEW.refund_id);
    PERFORM settlement.assert_payment_balance(NEW.tenant_id, NEW.payment_id);
  ELSE
    PERFORM settlement.assert_payment_balance(NEW.tenant_id, NEW.payment_id);
  END IF;

  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER settlement_refund_unallocated_trigger
AFTER INSERT ON settlement.refund_claims
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION settlement.assert_unallocated_amount();--> statement-breakpoint
CREATE TRIGGER settlement_refund_claims_immutable_trigger
BEFORE UPDATE OR DELETE ON settlement.refund_claims
FOR EACH ROW EXECUTE FUNCTION settlement.protect_posted_payments();
--> statement-breakpoint
CREATE TRIGGER settlement_refund_claims_no_truncate_trigger
BEFORE TRUNCATE ON settlement.refund_claims
FOR EACH STATEMENT EXECUTE FUNCTION settlement.protect_posted_payments();
