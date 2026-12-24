-- owner: procurement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a confirmed purchase order keeps a snapshot of what it said (ADR-0188). One confirmed before
--   has none, because what it said then cannot be known.
ALTER TABLE "procurement"."purchase_orders" ADD COLUMN "issued_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD CONSTRAINT "purchase_orders_issued_snapshot_check" CHECK ("issued_snapshot" is null or ("status" <> 'draft'
        and "issued_snapshot"->>'schemaVersion' = '2'
        and "issued_snapshot"->>'tenantId' = "tenant_id"::text
        and "issued_snapshot" #>> '{source,id}' = "id"::text
        and "issued_snapshot" #>> '{payload,number}' is not distinct from "number") is true);
