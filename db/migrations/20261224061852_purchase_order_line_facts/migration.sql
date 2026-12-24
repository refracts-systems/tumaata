-- owner: procurement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: an order line records its position, unit, and estimated tax, and an order its tax total and
--   grand total (ADR-0188). Orders confirmed before keep none, because it cannot be known.
ALTER TABLE "procurement"."purchase_order_line_terms" ADD COLUMN "net_amount" numeric(24,2);--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_line_terms" ADD COLUMN "tax_rate" numeric(7,4);--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_line_terms" ADD COLUMN "tax_amount" numeric(24,2);--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_lines" ADD COLUMN "position" integer;--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_lines" ADD COLUMN "unit_of_measure" text;--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD COLUMN "tax_total" numeric(24,2);--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD COLUMN "grand_total" numeric(24,2);--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_tenant_order_position_key" UNIQUE("tenant_id","purchase_order_id","position");--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_line_terms" ADD CONSTRAINT "purchase_order_line_terms_tax_check" CHECK (num_nonnulls("net_amount", "tax_rate", "tax_amount") in (0, 3) and
      "net_amount" >= 0 and "tax_rate" between 0 and 100 and "tax_amount" >= 0);--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_position_check" CHECK ("position" >= 1);--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_unit_of_measure_check" CHECK ("unit_of_measure" ~ '^[A-Z][A-Z0-9_-]*$');--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD CONSTRAINT "purchase_orders_tax_check" CHECK (("tax_total" is null and "grand_total" is null) or
      ("status" <> 'draft' and "tax_total" >= 0 and
        "grand_total" is not null and "grand_total" = "total" + "tax_total"));
