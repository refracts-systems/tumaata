-- owners: quality
-- reviewed: 2027-01-01
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0314: inspections are found by their number and by the document that brought the goods, recalls by what was written

CREATE INDEX "inspections_source_idx" ON "quality"."inspections" ("tenant_id","source_id") WHERE "source_id" is not null;--> statement-breakpoint
CREATE INDEX "inspections_search_idx" ON "quality"."inspections" USING gin (system.search_vector("number"));--> statement-breakpoint
CREATE INDEX "recalls_search_idx" ON "quality"."recalls" USING gin (system.search_vector(("number" || ' ' || coalesce("reference", '') || ' ' || "reason")));
