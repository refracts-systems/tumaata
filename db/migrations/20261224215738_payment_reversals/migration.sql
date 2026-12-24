-- owners: settlement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0209: a payment that bounced or was recorded wrongly is undone as a whole by its own row on a later day; payments, allocations, and claims stay immutable

CREATE TABLE "settlement"."payment_reversals" (
	"tenant_id" uuid,
	"payment_id" uuid,
	"reversed_on" date NOT NULL,
	"reason" text NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"reversed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_reversals_pkey" PRIMARY KEY("tenant_id","payment_id"),
	CONSTRAINT "payment_reversals_reason_check" CHECK ("reason" ~ '[^[:space:]]')
);
--> statement-breakpoint
ALTER TABLE "settlement"."payment_reversals" ADD CONSTRAINT "payment_reversals_payment_fkey" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "settlement"."payments"("tenant_id","id");--> statement-breakpoint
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

  SELECT reversed_on INTO undone_on
  FROM settlement.payment_reversals WHERE tenant_id = tenant AND payment_id = payment;

  IF undone_on IS NOT NULL THEN
    IF paid.unallocated_amount <> 0 OR given_back <> 0 OR undone_on < paid.payment_date
      OR EXISTS (SELECT FROM settlement.payment_allocations
        WHERE tenant_id = tenant AND payment_id = payment AND allocated_on > undone_on) THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        CONSTRAINT = 'settlement_payment_reversal_check',
        MESSAGE = 'a reversed payment has nothing left, was not refunded, and was not used later';
    END IF;

    RETURN;
  END IF;

  -- What documents took, what refunds gave back of it, and, for a refund, what it gave back itself.
  SELECT given_back
    + coalesce((SELECT sum(amount) FROM settlement.payment_allocations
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
CREATE CONSTRAINT TRIGGER settlement_payment_reversal_unallocated_trigger
AFTER INSERT ON settlement.payment_reversals
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION settlement.assert_unallocated_amount();--> statement-breakpoint
CREATE TRIGGER settlement_payment_reversals_immutable_trigger
BEFORE UPDATE OR DELETE ON settlement.payment_reversals
FOR EACH ROW EXECUTE FUNCTION settlement.protect_posted_payments();--> statement-breakpoint
CREATE TRIGGER settlement_payment_reversals_no_truncate_trigger
BEFORE TRUNCATE ON settlement.payment_reversals
FOR EACH STATEMENT EXECUTE FUNCTION settlement.protect_posted_payments();--> statement-breakpoint
CREATE OR REPLACE FUNCTION settlement.assert_bank_match()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, settlement
AS $$
DECLARE
  line_amount numeric;
  statement_entity uuid;
  statement_account uuid;
  payment_direction settlement.payment_direction;
  payment_entity uuid;
  payment_account uuid;
  payment_cash numeric;
  line_matched numeric;
  payment_matched numeric;
BEGIN
  IF NEW.reversed_at IS NOT NULL THEN
    RETURN NULL;
  END IF;

  SELECT l.amount, s.legal_entity_id, s.bank_account_id
  INTO line_amount, statement_entity, statement_account
  FROM settlement.bank_statement_lines l
  JOIN settlement.bank_statements s ON s.tenant_id = l.tenant_id AND s.id = l.statement_id
  WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.line_id;

  SELECT p.direction, p.legal_entity_id, p.cash_account_id, p.amount - p.withheld_amount
  INTO payment_direction, payment_entity, payment_account, payment_cash
  FROM settlement.payments p
  WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payment_id;

  IF statement_entity <> payment_entity OR statement_account IS DISTINCT FROM payment_account THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'bank_line_matches_scope_check',
      MESSAGE = 'a match joins a line and a payment of one legal entity and bank account';
  END IF;

  -- The money of a reversed payment also went back, on a line of the other direction.
  IF (line_amount > 0) <> (payment_direction = 'incoming')
    AND NOT EXISTS (SELECT FROM settlement.payment_reversals
      WHERE tenant_id = NEW.tenant_id AND payment_id = NEW.payment_id) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'bank_line_matches_direction_check',
      MESSAGE = 'money in matches a receipt and money out matches a payment';
  END IF;

  SELECT coalesce(sum(amount), 0)
  INTO line_matched
  FROM settlement.bank_line_matches
  WHERE tenant_id = NEW.tenant_id AND line_id = NEW.line_id AND reversed_at IS NULL;

  IF line_matched > abs(line_amount) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'bank_line_matches_line_total_check',
      MESSAGE = 'matches cannot exceed the statement line';
  END IF;

  SELECT coalesce(sum(m.amount), 0)
  INTO payment_matched
  FROM settlement.bank_line_matches m
  JOIN settlement.bank_statement_lines l ON l.tenant_id = m.tenant_id AND l.id = m.line_id
  WHERE m.tenant_id = NEW.tenant_id AND m.payment_id = NEW.payment_id AND m.reversed_at IS NULL
    AND (l.amount > 0) = (line_amount > 0);

  IF payment_matched > payment_cash THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'bank_line_matches_payment_total_check',
      MESSAGE = 'matches cannot exceed the cash of the payment';
  END IF;

  RETURN NULL;
END;
$$;
