-- owners: billing, sales
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0200 lets a customer get one invoice a month, whose lines keep their order and delivery

CREATE TYPE "sales"."invoice_cadence" AS ENUM('order', 'month');--> statement-breakpoint
ALTER TABLE "sales"."customers" ADD COLUMN "invoice_cadence" "sales"."invoice_cadence" DEFAULT 'order'::"sales"."invoice_cadence" NOT NULL;--> statement-breakpoint
ALTER TABLE "billing"."invoice_lines" ADD COLUMN "order_id" uuid;--> statement-breakpoint
ALTER TABLE "billing"."invoice_lines" ADD COLUMN "delivery_id" uuid;--> statement-breakpoint
CREATE INDEX "invoice_lines_order_idx" ON "billing"."invoice_lines" ("tenant_id","order_id");--> statement-breakpoint
ALTER TABLE "billing"."invoice_lines" ADD CONSTRAINT "invoice_lines_delivery_check" CHECK (("order_id" is null) = ("delivery_id" is null));