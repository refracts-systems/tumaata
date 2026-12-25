-- owners: quality
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0226: a decision can name the last day the accepted lots may leave without the next test

ALTER TABLE "quality"."inspection_decisions" ADD COLUMN "retest_on" date;
