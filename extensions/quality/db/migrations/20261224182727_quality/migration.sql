-- owners: quality
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0197 and ADR-0136: the quality extension keeps inspection rules, inspections, and their decisions in its own migration chain, with no foreign key into core

CREATE SCHEMA "quality";
--> statement-breakpoint
CREATE TYPE "quality"."inspection_status" AS ENUM('open', 'proposed', 'decided');--> statement-breakpoint
CREATE TYPE "quality"."part_outcome" AS ENUM('accept', 'reject', 'return');--> statement-breakpoint
CREATE TABLE "quality"."inspection_decision_parts" (
	"tenant_id" uuid,
	"decision_id" uuid,
	"position" integer,
	"outcome" "quality"."part_outcome" NOT NULL,
	"quantity" bigint NOT NULL,
	"identity" jsonb,
	"reason" text,
	"reason_code" text,
	CONSTRAINT "inspection_decision_parts_pkey" PRIMARY KEY("tenant_id","decision_id","position"),
	CONSTRAINT "inspection_decision_parts_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "inspection_decision_parts_reason_check" CHECK ("outcome" = 'accept' or "reason" is not null)
);
--> statement-breakpoint
CREATE TABLE "quality"."inspection_decisions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"inspection_id" uuid NOT NULL,
	"checked_quantity" bigint NOT NULL,
	"results" jsonb NOT NULL,
	"note" text,
	"decided_by" text NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applied_at" timestamp with time zone,
	"applied_by" text,
	CONSTRAINT "inspection_decisions_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "inspection_decisions_checked_check" CHECK ("checked_quantity" > 0),
	CONSTRAINT "inspection_decisions_results_check" CHECK (jsonb_typeof("results") = 'array'),
	CONSTRAINT "inspection_decisions_applied_check" CHECK (("applied_at" is null) = ("applied_by" is null))
);
--> statement-breakpoint
CREATE TABLE "quality"."inspection_rules" (
	"tenant_id" uuid,
	"item_id" uuid,
	"on_receipt" boolean NOT NULL,
	"second_release" boolean NOT NULL,
	"characteristics" jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inspection_rules_pkey" PRIMARY KEY("tenant_id","item_id"),
	CONSTRAINT "inspection_rules_characteristics_check" CHECK (jsonb_typeof("characteristics") = 'array')
);
--> statement-breakpoint
CREATE TABLE "quality"."inspections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"number" text NOT NULL,
	"quantity" bigint NOT NULL,
	"identity" jsonb,
	"status" "quality"."inspection_status" DEFAULT 'open'::"quality"."inspection_status" NOT NULL,
	"source_type" text,
	"source_id" uuid,
	"reason" text NOT NULL,
	"second_release" boolean NOT NULL,
	"characteristics" jsonb NOT NULL,
	"opened_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inspections_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "inspections_number_key" UNIQUE("tenant_id","legal_entity_id","number"),
	CONSTRAINT "inspections_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "inspections_source_check" CHECK (("source_type" is null) = ("source_id" is null)),
	CONSTRAINT "inspections_characteristics_check" CHECK (jsonb_typeof("characteristics") = 'array')
);
--> statement-breakpoint
CREATE INDEX "inspection_decisions_inspection_idx" ON "quality"."inspection_decisions" ("tenant_id","inspection_id");--> statement-breakpoint
CREATE INDEX "inspections_item_idx" ON "quality"."inspections" ("tenant_id","item_id","status");--> statement-breakpoint
ALTER TABLE "quality"."inspection_decision_parts" ADD CONSTRAINT "inspection_decision_parts_decision_fkey" FOREIGN KEY ("tenant_id","decision_id") REFERENCES "quality"."inspection_decisions"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "quality"."inspection_decisions" ADD CONSTRAINT "inspection_decisions_inspection_fkey" FOREIGN KEY ("tenant_id","inspection_id") REFERENCES "quality"."inspections"("tenant_id","id");--> statement-breakpoint
CREATE FUNCTION "quality"."refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'a decision is never edited or deleted' USING ERRCODE = '23514', CONSTRAINT = 'inspection_decisions_immutable'; END; $$;--> statement-breakpoint
CREATE FUNCTION "quality"."guard_decision_update"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.applied_at IS NOT NULL OR (to_jsonb(NEW) - 'applied_at' - 'applied_by') <> (to_jsonb(OLD) - 'applied_at' - 'applied_by') THEN RAISE EXCEPTION 'a decision is carried out once and otherwise kept as written' USING ERRCODE = '23514', CONSTRAINT = 'inspection_decisions_immutable'; END IF; RETURN NEW; END; $$;--> statement-breakpoint
CREATE TRIGGER "inspection_decisions_update_trigger"
BEFORE UPDATE ON "quality"."inspection_decisions"
FOR EACH ROW EXECUTE FUNCTION "quality"."guard_decision_update"();--> statement-breakpoint
CREATE TRIGGER "inspection_decisions_kept_trigger"
BEFORE DELETE ON "quality"."inspection_decisions"
FOR EACH ROW EXECUTE FUNCTION "quality"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "inspection_decision_parts_kept_trigger"
BEFORE UPDATE OR DELETE ON "quality"."inspection_decision_parts"
FOR EACH ROW EXECUTE FUNCTION "quality"."refuse_change"();
