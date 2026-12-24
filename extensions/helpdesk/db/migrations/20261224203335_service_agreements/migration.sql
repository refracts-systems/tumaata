-- owners: helpdesk
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0198 decision 5 lets an agreement with a customer give the promise of a ticket; the exclusion constraint, on the btree_gist that the core installs, and the triggers are written by hand

ALTER TYPE "helpdesk"."target_source" ADD VALUE 'agreement' BEFORE 'category';--> statement-breakpoint
CREATE TABLE "helpdesk"."service_agreement_targets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"agreement_id" uuid NOT NULL,
	"category" text,
	"priority" "helpdesk"."ticket_priority" NOT NULL,
	"first_response_minutes" integer,
	"resolution_minutes" integer NOT NULL,
	CONSTRAINT "service_agreement_targets_promise_key" UNIQUE NULLS NOT DISTINCT("tenant_id","agreement_id","category","priority"),
	CONSTRAINT "service_agreement_targets_minutes_check" CHECK ("resolution_minutes" > 0 and ("first_response_minutes" is null or "first_response_minutes" > 0))
);
--> statement-breakpoint
CREATE TABLE "helpdesk"."service_agreements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"hours" jsonb,
	"signed_by" text NOT NULL,
	"ended_by" text,
	"end_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_agreements_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_agreements_reference_check" CHECK ("reference" ~ '[^[:space:]]'),
	CONSTRAINT "service_agreements_period_check" CHECK ("ends_on" >= "starts_on"),
	CONSTRAINT "service_agreements_ended_check" CHECK (("ended_by" is null) = ("end_reason" is null) and
      ("ended_by" is null or "ends_on" is not null))
);
--> statement-breakpoint
ALTER TABLE "helpdesk"."ticket_clocks" ADD COLUMN "agreement_id" uuid;--> statement-breakpoint
ALTER TABLE "helpdesk"."tickets" ADD COLUMN "customer_id" uuid;--> statement-breakpoint
CREATE INDEX "ticket_clocks_finished_idx" ON "helpdesk"."ticket_clocks" ("tenant_id","finished_at");--> statement-breakpoint
ALTER TABLE "helpdesk"."service_agreement_targets" ADD CONSTRAINT "service_agreement_targets_agreement_fkey" FOREIGN KEY ("tenant_id","agreement_id") REFERENCES "helpdesk"."service_agreements"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "helpdesk"."ticket_clocks" ADD CONSTRAINT "ticket_clocks_agreement_fkey" FOREIGN KEY ("tenant_id","agreement_id") REFERENCES "helpdesk"."service_agreements"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "helpdesk"."ticket_clocks" ADD CONSTRAINT "ticket_clocks_agreement_check" CHECK (("target_source"::text = 'agreement') = ("agreement_id" is not null));--> statement-breakpoint
ALTER TABLE "helpdesk"."service_agreements" ADD CONSTRAINT "service_agreements_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "legal_entity_id" WITH =, "customer_id" WITH =, daterange("starts_on", "ends_on", '[]') WITH &&);--> statement-breakpoint
CREATE FUNCTION "helpdesk"."keep_service_agreement"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.ended_by IS NULL AND NEW.ended_by IS NOT NULL AND (OLD.ends_on IS NULL OR NEW.ends_on < OLD.ends_on) AND to_jsonb(NEW) - ARRAY['ends_on', 'ended_by', 'end_reason'] = to_jsonb(OLD) - ARRAY['ends_on', 'ended_by', 'end_reason'] THEN RETURN NEW; END IF; RAISE EXCEPTION 'the terms of a service agreement never change; it can end earlier once' USING ERRCODE = '55000'; END; $$;--> statement-breakpoint
CREATE TRIGGER "service_agreements_keep_trigger"
BEFORE UPDATE ON "helpdesk"."service_agreements"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."keep_service_agreement"();--> statement-breakpoint
CREATE TRIGGER "service_agreements_no_delete_trigger"
BEFORE DELETE ON "helpdesk"."service_agreements"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."refuse_history_change"();--> statement-breakpoint
CREATE TRIGGER "service_agreements_no_truncate_trigger"
BEFORE TRUNCATE ON "helpdesk"."service_agreements"
FOR EACH STATEMENT EXECUTE FUNCTION "helpdesk"."refuse_history_change"();--> statement-breakpoint
CREATE TRIGGER "service_agreement_targets_append_only_trigger"
BEFORE UPDATE OR DELETE ON "helpdesk"."service_agreement_targets"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."refuse_history_change"();--> statement-breakpoint
CREATE TRIGGER "service_agreement_targets_no_truncate_trigger"
BEFORE TRUNCATE ON "helpdesk"."service_agreement_targets"
FOR EACH STATEMENT EXECUTE FUNCTION "helpdesk"."refuse_history_change"();
