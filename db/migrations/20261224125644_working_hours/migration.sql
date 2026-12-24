-- owners: situations
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0198 publishes the working hours of a legal entity in versions that are never edited

CREATE TABLE "situations"."working_hours" (
	"tenant_id" uuid,
	"legal_entity_id" uuid,
	"version" integer,
	"time_zone" text NOT NULL,
	"weekly" jsonb NOT NULL,
	"exceptions" jsonb NOT NULL,
	"nominal_day_minutes" integer NOT NULL,
	"published_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "working_hours_pkey" PRIMARY KEY("tenant_id","legal_entity_id","version"),
	CONSTRAINT "working_hours_nominal_day_check" CHECK ("nominal_day_minutes" between 1 and 1440)
);
--> statement-breakpoint
ALTER TABLE "situations"."working_hours" ADD CONSTRAINT "working_hours_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
CREATE OR REPLACE FUNCTION situations.keep_working_hours() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, situations AS $$ BEGIN RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'working_hours_immutable', MESSAGE = 'published working hours are never edited or deleted'; END $$;--> statement-breakpoint
CREATE TRIGGER situations_working_hours_immutable_trigger BEFORE UPDATE OR DELETE ON situations.working_hours FOR EACH ROW EXECUTE FUNCTION situations.keep_working_hours();--> statement-breakpoint
CREATE TRIGGER situations_working_hours_no_truncate_trigger BEFORE TRUNCATE ON situations.working_hours FOR EACH STATEMENT EXECUTE FUNCTION situations.keep_working_hours();
