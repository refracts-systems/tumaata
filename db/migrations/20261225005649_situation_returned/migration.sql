-- owners: situations
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0229: a situation whose owner can no longer own it goes back, and people are told

ALTER TABLE "situations"."inbox" DROP CONSTRAINT "inbox_kind_check", ADD CONSTRAINT "inbox_kind_check" CHECK ("kind" in ('opened', 'raised', 'escalated', 'returned', 'resolved'));