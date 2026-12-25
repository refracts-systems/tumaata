-- owners: procurement, situations
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0221 keeps the day we asked a supplier for and the day it promised, with every change

CREATE TABLE "procurement"."purchase_order_line_dates" (
	"tenant_id" uuid,
	"purchase_order_id" uuid NOT NULL,
	"purchase_order_line_id" uuid,
	"kind" text,
	"version" integer,
	"due_on" date NOT NULL,
	"reason" text,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_order_line_dates_pkey" PRIMARY KEY("tenant_id","purchase_order_line_id","kind","version"),
	CONSTRAINT "purchase_order_line_dates_kind_check" CHECK ("kind" in ('requested', 'promised')),
	CONSTRAINT "purchase_order_line_dates_reason_check" CHECK ("version" = 1 or ("version" > 1 and coalesce("reason", '') ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE INDEX "purchase_order_line_dates_order_idx" ON "procurement"."purchase_order_line_dates" ("tenant_id","purchase_order_id");--> statement-breakpoint
CREATE INDEX "purchase_order_line_dates_due_idx" ON "procurement"."purchase_order_line_dates" ("tenant_id","due_on");--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_line_dates" ADD CONSTRAINT "purchase_order_line_dates_line_fkey" FOREIGN KEY ("tenant_id","purchase_order_id","purchase_order_line_id") REFERENCES "procurement"."purchase_order_lines"("tenant_id","purchase_order_id","id");--> statement-breakpoint
ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (("type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'ticket_response_deadline', 'ticket_resolution_deadline', 'payee_account_unconfirmed', 'delivery_difference', 'return_waiting', 'payment_promise_broken', 'delivery_late', 'arrival_late') and "legal_entity_id" is not null) or
      ("type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered') and "legal_entity_id" is null));--> statement-breakpoint
CREATE FUNCTION procurement.protect_purchase_order_line_dates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, procurement
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'purchase_order_line_dates_immutable',
    MESSAGE = 'another day for a purchase order line is added, not changed';
END;
$$;--> statement-breakpoint
CREATE TRIGGER procurement_purchase_order_line_dates_immutable_trigger
BEFORE UPDATE OR DELETE ON procurement.purchase_order_line_dates
FOR EACH ROW EXECUTE FUNCTION procurement.protect_purchase_order_line_dates();--> statement-breakpoint
CREATE TRIGGER procurement_purchase_order_line_dates_no_truncate_trigger
BEFORE TRUNCATE ON procurement.purchase_order_line_dates
FOR EACH STATEMENT EXECUTE FUNCTION procurement.protect_purchase_order_line_dates();
