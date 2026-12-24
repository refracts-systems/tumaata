-- owners: helpdesk
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4, with the triggers and the first rows added by hand
-- rationale: ADR-0190 keeps what happened to a ticket in rows that nobody can edit

CREATE TYPE "helpdesk"."ticket_event_kind" AS ENUM('created', 'assigned', 'transitioned', 'resolved', 'closed', 'reopened', 'linked');--> statement-breakpoint
CREATE TABLE "helpdesk"."ticket_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"kind" "helpdesk"."ticket_event_kind" NOT NULL,
	"actor" text NOT NULL,
	"status" "helpdesk"."ticket_status" NOT NULL,
	"assignee" text,
	"note" text,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ticket_events_ticket_idx" ON "helpdesk"."ticket_events" ("tenant_id","ticket_id","occurred_at");--> statement-breakpoint
ALTER TABLE "helpdesk"."ticket_events" ADD CONSTRAINT "ticket_events_ticket_fkey" FOREIGN KEY ("tenant_id","ticket_id") REFERENCES "helpdesk"."tickets"("tenant_id","id");--> statement-breakpoint
-- What is known of a ticket made before this table: who asked, and when.
INSERT INTO "helpdesk"."ticket_events" ("tenant_id", "ticket_id", "kind", "actor", "status", "occurred_at")
SELECT "tenant_id", "id", 'created', "requester", 'open', "created_at" FROM "helpdesk"."tickets";--> statement-breakpoint
CREATE FUNCTION "helpdesk"."refuse_history_change"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'ticket history is append-only' USING ERRCODE = '55000'; END; $$;--> statement-breakpoint
CREATE TRIGGER "ticket_events_append_only_trigger"
BEFORE UPDATE OR DELETE ON "helpdesk"."ticket_events"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."refuse_history_change"();--> statement-breakpoint
CREATE TRIGGER "ticket_events_no_truncate_trigger"
BEFORE TRUNCATE ON "helpdesk"."ticket_events"
FOR EACH STATEMENT EXECUTE FUNCTION "helpdesk"."refuse_history_change"();
