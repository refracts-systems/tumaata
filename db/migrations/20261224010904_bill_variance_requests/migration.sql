-- owner: billing
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: an approved variance covers the bill it was asked for (BIL-BILL-2), so the bill's
--   content is kept with the request and never changes. Requests made before this migration have
--   none: a pending one gets it when it is asked for again, an approved one covers no bill.

CREATE TABLE "billing"."bill_variance_requests" (
	"tenant_id" uuid,
	"approval_request_id" uuid,
	"bill_id" uuid NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_variance_requests_pkey" PRIMARY KEY("tenant_id","approval_request_id"),
	CONSTRAINT "bill_variance_requests_content_check" CHECK ("content" <> '')
);
--> statement-breakpoint
ALTER TABLE "billing"."bill_variance_requests" ADD CONSTRAINT "bill_variance_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE FUNCTION billing.protect_bill_variance_request()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, billing
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'billing_bill_variance_request_immutable',
    MESSAGE = 'the content a bill variance was approved for is immutable';
END;
$$;--> statement-breakpoint
CREATE TRIGGER billing_bill_variance_requests_immutable_trigger
BEFORE UPDATE ON billing.bill_variance_requests
FOR EACH ROW EXECUTE FUNCTION billing.protect_bill_variance_request();
