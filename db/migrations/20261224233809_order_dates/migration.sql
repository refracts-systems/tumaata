-- owners: sales, situations
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0221 keeps the day a customer asked for and the day that was promised, with every change

CREATE TABLE "sales"."order_line_dates" (
	"tenant_id" uuid,
	"order_line_id" uuid,
	"kind" text,
	"version" integer,
	"due_on" date NOT NULL,
	"reason" text,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_line_dates_pkey" PRIMARY KEY("tenant_id","order_line_id","kind","version"),
	CONSTRAINT "order_line_dates_kind_check" CHECK ("kind" in ('requested', 'promised')),
	CONSTRAINT "order_line_dates_reason_check" CHECK ("version" = 1 or ("version" > 1 and coalesce("reason", '') ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE INDEX "order_line_dates_due_idx" ON "sales"."order_line_dates" ("tenant_id","kind","due_on");--> statement-breakpoint
ALTER TABLE "sales"."order_line_dates" ADD CONSTRAINT "order_line_dates_line_fkey" FOREIGN KEY ("tenant_id","order_line_id") REFERENCES "sales"."order_lines"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (("type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'ticket_response_deadline', 'ticket_resolution_deadline', 'payee_account_unconfirmed', 'delivery_difference', 'return_waiting', 'payment_promise_broken', 'delivery_late') and "legal_entity_id" is not null) or
      ("type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered') and "legal_entity_id" is null));--> statement-breakpoint
CREATE FUNCTION sales.protect_order_line_dates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, sales
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'order_line_dates_immutable',
    MESSAGE = 'another day for an order line is added, not changed';
END;
$$;--> statement-breakpoint
CREATE TRIGGER sales_order_line_dates_immutable_trigger
BEFORE UPDATE OR DELETE ON sales.order_line_dates
FOR EACH ROW EXECUTE FUNCTION sales.protect_order_line_dates();--> statement-breakpoint
CREATE TRIGGER sales_order_line_dates_no_truncate_trigger
BEFORE TRUNCATE ON sales.order_line_dates
FOR EACH STATEMENT EXECUTE FUNCTION sales.protect_order_line_dates();
