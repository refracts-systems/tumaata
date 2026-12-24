-- owners: quality
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0203: sampling plans per item, the supplier and the level of an inspection, the verdict of each decision (earlier ones are given theirs from their results and parts), and a record of arrivals that were not inspected; what a supplier's record is made of is never edited or removed

CREATE TYPE "quality"."inspection_level" AS ENUM('tightened', 'normal', 'relaxed');--> statement-breakpoint
CREATE TABLE "quality"."skipped_arrivals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"supplier_party_id" uuid NOT NULL,
	"quantity" bigint NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"received_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skipped_arrivals_source_key" UNIQUE("tenant_id","source_type","source_id","item_id"),
	CONSTRAINT "skipped_arrivals_quantity_check" CHECK ("quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "quality"."inspection_decisions" ADD COLUMN "defective_quantity" bigint;--> statement-breakpoint
ALTER TABLE "quality"."inspection_decisions" ADD COLUMN "passed" boolean;--> statement-breakpoint
ALTER TABLE "quality"."inspection_decisions" DISABLE TRIGGER "inspection_decisions_update_trigger";--> statement-breakpoint
UPDATE "quality"."inspection_decisions" AS "decision" SET "passed" = NOT jsonb_path_exists("decision"."results", '$[*] ? (@.passed == false)') AND NOT EXISTS (SELECT 1 FROM "quality"."inspection_decision_parts" AS "part" WHERE "part"."tenant_id" = "decision"."tenant_id" AND "part"."decision_id" = "decision"."id" AND "part"."outcome" <> 'accept');--> statement-breakpoint
ALTER TABLE "quality"."inspection_decisions" ENABLE TRIGGER "inspection_decisions_update_trigger";--> statement-breakpoint
ALTER TABLE "quality"."inspection_decisions" ALTER COLUMN "passed" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "quality"."inspection_rules" ADD COLUMN "sampling" jsonb;--> statement-breakpoint
ALTER TABLE "quality"."inspection_rules" ADD COLUMN "supplier_levels" jsonb;--> statement-breakpoint
ALTER TABLE "quality"."inspections" ADD COLUMN "supplier_party_id" uuid;--> statement-breakpoint
ALTER TABLE "quality"."inspections" ADD COLUMN "level" "quality"."inspection_level" DEFAULT 'normal'::"quality"."inspection_level" NOT NULL;--> statement-breakpoint
ALTER TABLE "quality"."inspections" ADD COLUMN "sample_size" bigint;--> statement-breakpoint
ALTER TABLE "quality"."inspections" ADD COLUMN "accept_up_to" bigint;--> statement-breakpoint
CREATE INDEX "inspections_supplier_idx" ON "quality"."inspections" ("tenant_id","item_id","supplier_party_id","created_at") WHERE "supplier_party_id" is not null;--> statement-breakpoint
CREATE INDEX "skipped_arrivals_supplier_idx" ON "quality"."skipped_arrivals" ("tenant_id","item_id","supplier_party_id","created_at");--> statement-breakpoint
ALTER TABLE "quality"."inspection_decisions" ADD CONSTRAINT "inspection_decisions_defective_check" CHECK ("defective_quantity" between 0 and "checked_quantity");--> statement-breakpoint
ALTER TABLE "quality"."inspection_rules" ADD CONSTRAINT "inspection_rules_sampling_check" CHECK (jsonb_typeof("sampling") = 'array');--> statement-breakpoint
ALTER TABLE "quality"."inspection_rules" ADD CONSTRAINT "inspection_rules_supplier_levels_check" CHECK (jsonb_typeof("supplier_levels") = 'object');--> statement-breakpoint
ALTER TABLE "quality"."inspections" ADD CONSTRAINT "inspections_sample_check" CHECK (("sample_size" is null) = ("accept_up_to" is null) and ("sample_size" is null or ("sample_size" between 1 and "quantity" and "accept_up_to" >= 0 and "accept_up_to" < "sample_size")));--> statement-breakpoint
CREATE FUNCTION "quality"."refuse_record_change"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'the record of a supplier is never edited or deleted' USING ERRCODE = '23514', CONSTRAINT = 'supplier_record_immutable'; END; $$;--> statement-breakpoint
CREATE TRIGGER "skipped_arrivals_kept_trigger"
BEFORE UPDATE OR DELETE ON "quality"."skipped_arrivals"
FOR EACH ROW EXECUTE FUNCTION "quality"."refuse_record_change"();--> statement-breakpoint
CREATE TRIGGER "skipped_arrivals_truncate_trigger"
BEFORE TRUNCATE ON "quality"."skipped_arrivals"
FOR EACH STATEMENT EXECUTE FUNCTION "quality"."refuse_record_change"();--> statement-breakpoint
CREATE TRIGGER "inspection_decisions_truncate_trigger"
BEFORE TRUNCATE ON "quality"."inspection_decisions"
FOR EACH STATEMENT EXECUTE FUNCTION "quality"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "inspection_decision_parts_truncate_trigger"
BEFORE TRUNCATE ON "quality"."inspection_decision_parts"
FOR EACH STATEMENT EXECUTE FUNCTION "quality"."refuse_change"();
