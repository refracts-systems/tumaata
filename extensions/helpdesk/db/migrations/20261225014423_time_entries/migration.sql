-- owners: helpdesk
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0232 keeps the time worked on tickets and the time an agreement includes; the triggers, which let an entry be withdrawn once and refuse every other change, are written by hand

CREATE TYPE "helpdesk"."allowance_period" AS ENUM('month', 'agreement');--> statement-breakpoint
CREATE TABLE "helpdesk"."time_entries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"worker" text NOT NULL,
	"worked_on" date NOT NULL,
	"minutes" integer NOT NULL,
	"note" text NOT NULL,
	"free_because" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_by" text,
	"withdrawn_because" text,
	CONSTRAINT "time_entries_minutes_check" CHECK ("minutes" between 1 and 1440),
	CONSTRAINT "time_entries_note_check" CHECK ("note" ~ '[^[:space:]]'),
	CONSTRAINT "time_entries_free_check" CHECK ("free_because" ~ '[^[:space:]]'),
	CONSTRAINT "time_entries_withdrawn_check" CHECK (num_nonnulls("withdrawn_at", "withdrawn_by", "withdrawn_because") in (0, 3) and
      ("withdrawn_because" is null or "withdrawn_because" ~ '[^[:space:]]'))
);
--> statement-breakpoint
ALTER TABLE "helpdesk"."service_agreements" ADD COLUMN "allowance_minutes" integer;--> statement-breakpoint
ALTER TABLE "helpdesk"."service_agreements" ADD COLUMN "allowance_per" "helpdesk"."allowance_period";--> statement-breakpoint
CREATE INDEX "time_entries_ticket_idx" ON "helpdesk"."time_entries" ("tenant_id","ticket_id","worked_on");--> statement-breakpoint
ALTER TABLE "helpdesk"."time_entries" ADD CONSTRAINT "time_entries_ticket_fkey" FOREIGN KEY ("tenant_id","ticket_id") REFERENCES "helpdesk"."tickets"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "helpdesk"."service_agreements" ADD CONSTRAINT "service_agreements_allowance_check" CHECK (("allowance_minutes" is null) = ("allowance_per" is null) and
      ("allowance_minutes" is null or "allowance_minutes" > 0));--> statement-breakpoint
CREATE FUNCTION "helpdesk"."keep_time_entry"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL AND to_jsonb(NEW) - ARRAY['withdrawn_at', 'withdrawn_by', 'withdrawn_because'] = to_jsonb(OLD) - ARRAY['withdrawn_at', 'withdrawn_by', 'withdrawn_because'] THEN RETURN NEW; END IF; RAISE EXCEPTION 'recorded time never changes; it can be withdrawn once' USING ERRCODE = '55000'; END; $$;--> statement-breakpoint
CREATE TRIGGER "time_entries_keep_trigger"
BEFORE UPDATE ON "helpdesk"."time_entries"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."keep_time_entry"();--> statement-breakpoint
CREATE TRIGGER "time_entries_no_delete_trigger"
BEFORE DELETE ON "helpdesk"."time_entries"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."refuse_history_change"();--> statement-breakpoint
CREATE TRIGGER "time_entries_no_truncate_trigger"
BEFORE TRUNCATE ON "helpdesk"."time_entries"
FOR EACH STATEMENT EXECUTE FUNCTION "helpdesk"."refuse_history_change"();
