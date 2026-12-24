-- owner: approvals
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0187 decision 11. A request keeps the legal entity of its document, where its approvers
--   must hold the capability. Existing requests keep none and stay with the tenant-wide approvers, the
--   only ones who could decide them until now, so nothing is backfilled.

ALTER TABLE "approvals"."approval_requests" ADD COLUMN "legal_entity_id" uuid;
