-- owner: settlement
-- reviewed: 2026-12-28
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a payment keeps the bank account it went to as it was that day (SET-PAYEE-2), so a later
--   correction in Party does not rewrite where the money went.

CREATE TABLE "settlement"."payment_payees" (
	"tenant_id" uuid,
	"payment_id" uuid,
	"bank_account_id" uuid NOT NULL,
	"bank_name" text NOT NULL,
	"account_number" text NOT NULL,
	"account_holder" text NOT NULL,
	CONSTRAINT "payment_payees_pkey" PRIMARY KEY("tenant_id","payment_id")
);
--> statement-breakpoint
CREATE INDEX "payment_payees_account_idx" ON "settlement"."payment_payees" ("tenant_id","bank_account_id");--> statement-breakpoint
ALTER TABLE "settlement"."payment_payees" ADD CONSTRAINT "payment_payees_payment_fkey" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "settlement"."payments"("tenant_id","id");--> statement-breakpoint
CREATE FUNCTION settlement.protect_payment_payee()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, settlement
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'settlement_payment_payee_immutable',
    MESSAGE = 'the bank account a payment went to is immutable';
END;
$$;--> statement-breakpoint
CREATE TRIGGER settlement_payment_payees_immutable_trigger
BEFORE UPDATE OR DELETE ON settlement.payment_payees
FOR EACH ROW EXECUTE FUNCTION settlement.protect_payment_payee();
