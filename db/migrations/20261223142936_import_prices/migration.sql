-- owners: onboarding, sales
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0115 imports prices, and a source record maps to the id of what it created

ALTER TYPE "onboarding"."import_object_kind" ADD VALUE 'price';--> statement-breakpoint
ALTER TABLE "sales"."price_list_items" ADD COLUMN "id" uuid DEFAULT uuidv7() NOT NULL;--> statement-breakpoint
ALTER TABLE "sales"."price_list_items" ADD CONSTRAINT "price_list_items_tenant_id_id_key" UNIQUE("tenant_id","id");