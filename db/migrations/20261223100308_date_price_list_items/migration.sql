-- owners: sales
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0181 dates each price; existing prices start on 1970-01-01, "from the beginning"

ALTER TABLE "sales"."price_list_items" ADD COLUMN "effective_from" date DEFAULT '1970-01-01' NOT NULL;--> statement-breakpoint
ALTER TABLE "sales"."price_list_items" ALTER COLUMN "effective_from" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "sales"."price_list_items" DROP CONSTRAINT "price_list_items_pkey";--> statement-breakpoint
ALTER TABLE "sales"."price_list_items" ADD CONSTRAINT "price_list_items_pkey" PRIMARY KEY ("tenant_id","price_list_id","product_id","effective_from");--> statement-breakpoint
ALTER TABLE "sales"."price_list_items" ALTER COLUMN "unit_price" DROP NOT NULL;
