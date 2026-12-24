-- owners: settlement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0216: an allocation has its own id, so it can be taken back and the document settled again; earlier ones keep the id that Billing knows them by, the payment's own

ALTER TABLE "settlement"."payment_allocations" ADD COLUMN "id" uuid;--> statement-breakpoint
ALTER TABLE "settlement"."payment_allocations" DISABLE TRIGGER settlement_payment_allocations_immutable_trigger;--> statement-breakpoint
UPDATE "settlement"."payment_allocations" SET "id" = "payment_id";--> statement-breakpoint
ALTER TABLE "settlement"."payment_allocations" ENABLE TRIGGER settlement_payment_allocations_immutable_trigger;--> statement-breakpoint
CREATE TABLE "settlement"."allocation_releases" (
	"tenant_id" uuid,
	"payment_id" uuid,
	"invoice_id" uuid,
	"allocation_id" uuid,
	"released_on" date NOT NULL,
	"reason" text NOT NULL,
	"journal_entry_id" uuid,
	"released_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "allocation_releases_pkey" PRIMARY KEY("tenant_id","payment_id","invoice_id","allocation_id"),
	CONSTRAINT "allocation_releases_reason_check" CHECK ("reason" ~ '[^[:space:]]')
);
--> statement-breakpoint
ALTER TABLE "settlement"."payment_allocations" DROP CONSTRAINT "payment_allocations_pkey";--> statement-breakpoint
ALTER TABLE "settlement"."payment_allocations" ADD PRIMARY KEY ("tenant_id","payment_id","invoice_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."allocation_releases" ADD CONSTRAINT "allocation_releases_allocation_fkey" FOREIGN KEY ("tenant_id","payment_id","invoice_id","allocation_id") REFERENCES "settlement"."payment_allocations"("tenant_id","payment_id","invoice_id","id");--> statement-breakpoint
CREATE OR REPLACE FUNCTION settlement.assert_payment_balance(tenant uuid, payment uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, settlement
AS $$
DECLARE
  paid settlement.payments%ROWTYPE;
  undone_on date;
  given_back numeric;
  settled numeric;
BEGIN
  SELECT * INTO paid FROM settlement.payments WHERE tenant_id = tenant AND id = payment;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- A refund that was reversed gave nothing back.
  SELECT coalesce(sum(claim.amount), 0) INTO given_back
  FROM settlement.refund_claims claim
  WHERE claim.tenant_id = tenant AND claim.payment_id = payment
    AND NOT EXISTS (SELECT FROM settlement.payment_reversals undone
      WHERE undone.tenant_id = tenant AND undone.payment_id = claim.refund_id);

  IF EXISTS (SELECT FROM settlement.allocation_releases released
      JOIN settlement.payment_allocations use USING (tenant_id, payment_id, invoice_id)
      WHERE released.tenant_id = tenant AND released.payment_id = payment
        AND released.allocation_id = use.id AND released.released_on < use.allocated_on)
    OR EXISTS (SELECT FROM settlement.payment_allocations use
      WHERE use.tenant_id = tenant AND use.payment_id = payment
        AND NOT EXISTS (SELECT FROM settlement.allocation_releases released
          WHERE released.tenant_id = tenant AND released.payment_id = payment
            AND released.invoice_id = use.invoice_id AND released.allocation_id = use.id)
      GROUP BY use.invoice_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'settlement_allocation_release_check',
      MESSAGE = 'a payment settles a document once at a time, and a release is not before its allocation';
  END IF;

  SELECT reversed_on INTO undone_on
  FROM settlement.payment_reversals WHERE tenant_id = tenant AND payment_id = payment;

  IF undone_on IS NOT NULL THEN
    IF paid.unallocated_amount <> 0 OR given_back <> 0 OR undone_on < paid.payment_date
      OR EXISTS (SELECT FROM settlement.payment_allocations
        WHERE tenant_id = tenant AND payment_id = payment AND allocated_on > undone_on)
      OR EXISTS (SELECT FROM settlement.allocation_releases
        WHERE tenant_id = tenant AND payment_id = payment AND released_on > undone_on) THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        CONSTRAINT = 'settlement_payment_reversal_check',
        MESSAGE = 'a reversed payment has nothing left, was not refunded, and was not used later';
    END IF;

    RETURN;
  END IF;

  -- What documents took, what refunds gave back of it, and, for a refund, what it gave back itself.
  SELECT given_back
    + coalesce((SELECT sum(use.amount) FROM settlement.payment_allocations use
      WHERE use.tenant_id = tenant AND use.payment_id = payment
        AND NOT EXISTS (SELECT FROM settlement.allocation_releases released
          WHERE released.tenant_id = tenant AND released.payment_id = payment
            AND released.invoice_id = use.invoice_id AND released.allocation_id = use.id)), 0)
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
CREATE CONSTRAINT TRIGGER settlement_allocation_release_unallocated_trigger
AFTER INSERT ON settlement.allocation_releases
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION settlement.assert_unallocated_amount();--> statement-breakpoint
CREATE TRIGGER settlement_allocation_releases_immutable_trigger
BEFORE UPDATE OR DELETE ON settlement.allocation_releases
FOR EACH ROW EXECUTE FUNCTION settlement.protect_posted_payments();--> statement-breakpoint
CREATE TRIGGER settlement_allocation_releases_no_truncate_trigger
BEFORE TRUNCATE ON settlement.allocation_releases
FOR EACH STATEMENT EXECUTE FUNCTION settlement.protect_posted_payments();
