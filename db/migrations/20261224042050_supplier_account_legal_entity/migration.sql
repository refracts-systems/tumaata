-- owner: procurement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4; backfill written by hand
-- rationale: ADR-0187 limits reads to a legal entity inside the owner's query, so a supplier account keeps the
--   legal entity of its Party relationship, which never changes. Every existing account takes it.
ALTER TABLE "procurement"."supplier_accounts" ADD COLUMN "legal_entity_id" uuid;--> statement-breakpoint
ALTER TABLE "procurement"."supplier_accounts" ADD CONSTRAINT "supplier_accounts_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
UPDATE "procurement"."supplier_accounts" AS "a"
SET "legal_entity_id" = "r"."legal_entity_id"
FROM "party"."party_relationships" AS "r"
WHERE "r"."tenant_id" = "a"."tenant_id" AND "r"."id" = "a"."supplier_relationship_id";
