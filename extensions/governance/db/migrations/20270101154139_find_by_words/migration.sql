-- owners: governance
-- reviewed: 2027-01-01
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0314: decisions are found by their number and title

CREATE INDEX "decision_records_search_idx" ON "governance"."decision_records" USING gin (system.search_vector(("number" || ' ' || "title")));
