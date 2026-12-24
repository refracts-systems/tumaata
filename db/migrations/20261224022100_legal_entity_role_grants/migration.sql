-- owner: authorization
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a role grant may cover one legal entity (ADR-0187); null is the whole tenant, so existing
--   grants keep their reach. Reading an exchange rate gets its own capability, because a rate belongs
--   to the whole tenant. Everyone who could read rates through the ledger keeps that right.

ALTER TABLE "authorization"."role_grants" ADD COLUMN "legal_entity_id" uuid;--> statement-breakpoint
INSERT INTO "authorization"."memberships" ("user_account_id", "tenant_id", "capability", "granted_by")
SELECT "user_account_id", "tenant_id", 'accounting.exchange_rate.read', "granted_by"
FROM "authorization"."memberships"
WHERE "capability" = 'accounting.ledger.read'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "authorization"."role_capabilities" ("tenant_id", "role_id", "capability", "added_by")
SELECT "tenant_id", "role_id", 'accounting.exchange_rate.read', "added_by"
FROM "authorization"."role_capabilities"
WHERE "capability" = 'accounting.ledger.read' AND "removed_at" IS NULL
ON CONFLICT DO NOTHING;
