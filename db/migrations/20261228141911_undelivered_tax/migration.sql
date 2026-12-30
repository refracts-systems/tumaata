-- owner: billing
-- reviewed: 2026-12-28
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0265 lets a purchase tax code say what happens to its input tax when the supply never takes place, and
--   keeps the bills, the units, and the input tax that a decision about missing goods is about. Rows are only added.

CREATE TABLE "billing"."missing_goods_clearing_bills" (
	"tenant_id" uuid,
	"clearing_id" uuid,
	"purchase_order_line_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"invoice_line_id" uuid,
	"quantity" bigint NOT NULL,
	"input_tax" numeric(24,2) NOT NULL,
	"undelivered" text NOT NULL,
	CONSTRAINT "missing_goods_clearing_bills_pkey" PRIMARY KEY("tenant_id","clearing_id","invoice_line_id"),
	CONSTRAINT "missing_goods_clearing_bills_values_check" CHECK ("quantity" > 0 and "input_tax" >= 0 and
        "undelivered" in ('review', 'stays', 'falls_away'))
);
--> statement-breakpoint
CREATE TABLE "billing"."missing_goods_undoing_bills" (
	"tenant_id" uuid,
	"undoing_id" uuid,
	"clearing_id" uuid NOT NULL,
	"invoice_line_id" uuid,
	"quantity" bigint NOT NULL,
	"input_tax" numeric(24,2) NOT NULL,
	CONSTRAINT "missing_goods_undoing_bills_pkey" PRIMARY KEY("tenant_id","undoing_id","invoice_line_id"),
	CONSTRAINT "missing_goods_undoing_bills_values_check" CHECK ("quantity" > 0 and "input_tax" >= 0)
);
--> statement-breakpoint
ALTER TABLE "tax"."tax_codes" ADD COLUMN "undelivered" text DEFAULT 'review' NOT NULL;--> statement-breakpoint
CREATE INDEX "missing_goods_undoing_bills_clearing_idx" ON "billing"."missing_goods_undoing_bills" ("tenant_id","clearing_id","invoice_line_id");--> statement-breakpoint
ALTER TABLE "billing"."missing_goods_clearing_bills" ADD CONSTRAINT "missing_goods_clearing_bills_line_fkey" FOREIGN KEY ("tenant_id","clearing_id","purchase_order_line_id") REFERENCES "billing"."missing_goods_clearing_lines"("tenant_id","clearing_id","purchase_order_line_id");--> statement-breakpoint
ALTER TABLE "billing"."missing_goods_clearing_bills" ADD CONSTRAINT "missing_goods_clearing_bills_invoice_fkey" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "billing"."invoices"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "billing"."missing_goods_undoing_bills" ADD CONSTRAINT "missing_goods_undoing_bills_bill_fkey" FOREIGN KEY ("tenant_id","clearing_id","invoice_line_id") REFERENCES "billing"."missing_goods_clearing_bills"("tenant_id","clearing_id","invoice_line_id");--> statement-breakpoint
ALTER TABLE "tax"."tax_codes" ADD CONSTRAINT "tax_codes_undelivered_check" CHECK ("undelivered" = 'review' or
        ("undelivered" in ('stays', 'falls_away') and "direction" = 'purchase'));--> statement-breakpoint
CREATE TRIGGER billing_missing_goods_clearing_bills_immutable_trigger
BEFORE UPDATE OR DELETE ON billing.missing_goods_clearing_bills
FOR EACH ROW EXECUTE FUNCTION billing.protect_missing_goods();--> statement-breakpoint
CREATE TRIGGER billing_missing_goods_undoing_bills_immutable_trigger
BEFORE UPDATE OR DELETE ON billing.missing_goods_undoing_bills
FOR EACH ROW EXECUTE FUNCTION billing.protect_missing_goods();
