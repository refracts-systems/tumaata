-- owners: authorization
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0199 lets a role be granted for one warehouse of a legal entity

ALTER TABLE "authorization"."role_grants" ADD COLUMN "warehouse_id" uuid;--> statement-breakpoint
ALTER TABLE "authorization"."role_grants" ADD CONSTRAINT "role_grants_warehouse_check" CHECK ("warehouse_id" is null or "legal_entity_id" is not null);