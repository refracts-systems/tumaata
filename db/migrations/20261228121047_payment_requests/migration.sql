-- owner: settlement
-- reviewed: 2026-12-28
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: an approval covers the payment it was asked for (SET-APPROVE-1), so what the payment states is
--   kept with the request and never changes.

CREATE TABLE "settlement"."payment_requests" (
	"tenant_id" uuid,
	"approval_request_id" uuid,
	"payment_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"payment_date" date NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_requests_pkey" PRIMARY KEY("tenant_id","approval_request_id"),
	CONSTRAINT "payment_requests_content_check" CHECK ("content" <> '')
);
--> statement-breakpoint
CREATE INDEX "payment_requests_payment_idx" ON "settlement"."payment_requests" ("tenant_id","payment_id");--> statement-breakpoint
ALTER TABLE "settlement"."payment_requests" ADD CONSTRAINT "payment_requests_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
CREATE FUNCTION settlement.protect_payment_request()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, settlement
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'settlement_payment_request_immutable',
    MESSAGE = 'the payment an approval was asked for is immutable';
END;
$$;--> statement-breakpoint
CREATE TRIGGER settlement_payment_requests_immutable_trigger
BEFORE UPDATE ON settlement.payment_requests
FOR EACH ROW EXECUTE FUNCTION settlement.protect_payment_request();
