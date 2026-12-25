-- owners: sales, procurement
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0231: a line says what it is for, so that a stage of the work can be a line of its own

ALTER TABLE "sales"."order_lines" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_lines" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "sales"."quotation_lines" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "sales"."order_lines" ADD CONSTRAINT "order_lines_description_check" CHECK ("description" ~ '\S');--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_description_check" CHECK ("description" ~ '\S');--> statement-breakpoint
ALTER TABLE "sales"."quotation_lines" ADD CONSTRAINT "quotation_lines_description_check" CHECK ("description" ~ '\S');