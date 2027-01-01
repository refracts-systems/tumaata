-- owners: helpdesk
-- reviewed: 2027-01-01
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0314: tickets are found by their number and title, and by the document they are about

CREATE INDEX "tickets_subject_idx" ON "helpdesk"."tickets" ("tenant_id","subject_id") WHERE "subject_id" is not null;--> statement-breakpoint
CREATE INDEX "tickets_search_idx" ON "helpdesk"."tickets" USING gin (system.search_vector(("number" || ' ' || "title")));
