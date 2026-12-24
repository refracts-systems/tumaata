-- owner: procurement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: an order and a supplier price state their currency (ADR-0188); existing rows keep none, because it cannot be known
ALTER TABLE "procurement"."purchase_orders" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "procurement"."supplier_prices" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD CONSTRAINT "purchase_orders_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "procurement"."supplier_prices" ADD CONSTRAINT "supplier_prices_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');