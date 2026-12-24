-- owners: sales
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0214 keeps on an order what it was priced against and its highest discount, so an order without a quotation can need an approval

ALTER TABLE "sales"."orders" ADD COLUMN "discount_percent" numeric(5,2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "sales"."orders" ADD COLUMN "price_basis" text DEFAULT 'unlisted' NOT NULL;--> statement-breakpoint
ALTER TABLE "sales"."orders" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "sales"."orders" ADD CONSTRAINT "orders_price_basis_check" CHECK ("price_basis" in ('quotation', 'listed', 'unlisted') and "discount_percent" between 0 and 100);--> statement-breakpoint
UPDATE "sales"."orders" SET "price_basis" = 'quotation' WHERE "quotation_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "sales"."order_lines" line WHERE line."tenant_id" = "orders"."tenant_id" AND line."order_id" = "orders"."id" AND NOT EXISTS (SELECT 1 FROM "sales"."order_line_terms" terms WHERE terms."tenant_id" = line."tenant_id" AND terms."order_line_id" = line."id"));
