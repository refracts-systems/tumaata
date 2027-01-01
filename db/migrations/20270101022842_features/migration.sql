-- owner: features
-- reviewed: 2027-01-01
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a company turns on a change of its work before the day on which it is on for all (ADR-0308). The table
-- is new and empty.
CREATE SCHEMA "features";
--> statement-breakpoint
CREATE TABLE "features"."feature_choices" (
	"tenant_id" uuid,
	"feature" text,
	"is_on" boolean NOT NULL,
	"changed_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feature_choices_pkey" PRIMARY KEY("tenant_id","feature"),
	CONSTRAINT "feature_choices_feature_check" CHECK ("feature" ~ '^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$')
);
--> statement-breakpoint
ALTER TABLE "features"."feature_choices" ADD CONSTRAINT "feature_choices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;