-- owners: accounting
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0207: what is bought and not kept in stock is an operating expense when it is received, on the account of the role or of a rule for that product; a rule needs its own key because it can name a product

ALTER TYPE "accounting"."posting_role" ADD VALUE 'operating_expense';--> statement-breakpoint
ALTER TABLE "accounting"."posting_rules" ADD COLUMN "id" uuid DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "accounting"."posting_rules" ADD COLUMN "product_id" uuid;--> statement-breakpoint
ALTER TABLE "accounting"."posting_rules" DROP CONSTRAINT "posting_rules_pkey";--> statement-breakpoint
ALTER TABLE "accounting"."posting_rules" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "accounting"."posting_rules" ADD CONSTRAINT "posting_rules_key" UNIQUE NULLS NOT DISTINCT("tenant_id","legal_entity_id","role","product_id");--> statement-breakpoint
ALTER TABLE "accounting"."posting_rules" ADD CONSTRAINT "posting_rules_product_fkey" FOREIGN KEY ("tenant_id","product_id") REFERENCES "product"."products"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "accounting"."posting_rules" ADD CONSTRAINT "posting_rules_product_check" CHECK ("product_id" is null or "role"::text = 'operating_expense');
