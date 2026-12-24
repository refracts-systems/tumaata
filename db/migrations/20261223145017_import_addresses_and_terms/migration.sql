-- owners: onboarding, settlement
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0115 imports addresses and payment terms, and a source record maps to the id of what it created

ALTER TYPE "onboarding"."import_object_kind" ADD VALUE 'address';--> statement-breakpoint
ALTER TYPE "onboarding"."import_object_kind" ADD VALUE 'payment_term';--> statement-breakpoint
ALTER TYPE "onboarding"."import_object_kind" ADD VALUE 'party_term';--> statement-breakpoint
ALTER TABLE "settlement"."party_payment_terms" ADD COLUMN "id" uuid DEFAULT uuidv7() NOT NULL;--> statement-breakpoint
ALTER TABLE "settlement"."party_payment_terms" ADD CONSTRAINT "party_payment_terms_tenant_id_id_key" UNIQUE("tenant_id","id");