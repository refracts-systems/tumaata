-- owner: authorization
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a direct grant says who made it, so one that a sole administrator gave themselves can
--   be found (ADR-0185). Existing grants stay null, because nobody recorded it.

ALTER TABLE "authorization"."memberships" ADD COLUMN "granted_by" uuid;
