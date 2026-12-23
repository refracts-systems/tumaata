-- owners: sales
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0181 gives a temporary price a last day beside the regular price of the same date

ALTER TABLE "sales"."price_list_items" ADD COLUMN "effective_to" date;--> statement-breakpoint
ALTER TABLE "sales"."price_list_items" ADD COLUMN "temporary" boolean GENERATED ALWAYS AS (effective_to is not null) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "sales"."price_list_items" DROP CONSTRAINT "price_list_items_pkey";--> statement-breakpoint
ALTER TABLE "sales"."price_list_items" ADD CONSTRAINT "price_list_items_pkey" PRIMARY KEY ("tenant_id","price_list_id","product_id","effective_from","temporary");--> statement-breakpoint
ALTER TABLE "sales"."price_list_items" ADD CONSTRAINT "price_list_items_period_check" CHECK ("effective_to" >= "effective_from");
