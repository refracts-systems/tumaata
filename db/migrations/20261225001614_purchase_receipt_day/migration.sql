-- owners: procurement
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: The day goods came in was used for the books and lost on the receipt itself (ADR-0224).

ALTER TABLE "procurement"."purchase_receipts" ADD COLUMN "received_on" date;