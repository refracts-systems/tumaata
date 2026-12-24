-- owners: insights
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0201 keeps what a figure should reach in dated versions that are never edited

CREATE SCHEMA "insights";
--> statement-breakpoint
CREATE TYPE "insights"."kpi_target_direction" AS ENUM('at_least', 'at_most');--> statement-breakpoint
CREATE TABLE "insights"."kpi_targets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"unit_id" uuid,
	"kpi" text NOT NULL,
	"version" integer NOT NULL,
	"from_period" text NOT NULL,
	"to_period" text,
	"amount" numeric(24,2),
	"currency" text NOT NULL,
	"direction" "insights"."kpi_target_direction" NOT NULL,
	"tolerance_percent" smallint NOT NULL,
	"reason" text NOT NULL,
	"set_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kpi_targets_version_key" UNIQUE NULLS NOT DISTINCT("tenant_id","legal_entity_id","unit_id","kpi","version"),
	CONSTRAINT "kpi_targets_subject_check" CHECK (num_nonnulls("legal_entity_id", "unit_id") = 1),
	CONSTRAINT "kpi_targets_period_check" CHECK ("from_period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and ("to_period" is null or
      ("to_period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and "to_period" >= "from_period"))),
	CONSTRAINT "kpi_targets_value_check" CHECK (("amount" is null or "amount" >= 0) and "currency" ~ '^[A-Z]{3}$' and
      "version" > 0 and "tolerance_percent" between 0 and 50 and "reason" ~ '[^[:space:]]')
);
--> statement-breakpoint
ALTER TABLE "insights"."kpi_targets" ADD CONSTRAINT "kpi_targets_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "insights"."kpi_targets" ADD CONSTRAINT "kpi_targets_unit_fkey" FOREIGN KEY ("tenant_id","unit_id") REFERENCES "party"."org_units"("tenant_id","id");--> statement-breakpoint
CREATE FUNCTION insights.keep_kpi_targets() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, insights AS $$ BEGIN RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'kpi_targets_immutable', MESSAGE = 'a KPI target is never edited or deleted; a later version replaces it'; END $$;--> statement-breakpoint
CREATE TRIGGER insights_kpi_targets_immutable_trigger BEFORE UPDATE OR DELETE ON insights.kpi_targets FOR EACH ROW EXECUTE FUNCTION insights.keep_kpi_targets();--> statement-breakpoint
CREATE TRIGGER insights_kpi_targets_no_truncate_trigger BEFORE TRUNCATE ON insights.kpi_targets FOR EACH STATEMENT EXECUTE FUNCTION insights.keep_kpi_targets();
