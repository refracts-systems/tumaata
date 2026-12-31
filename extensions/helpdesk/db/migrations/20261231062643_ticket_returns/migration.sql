-- owners: helpdesk
-- reviewed: 2026-12-31
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0286 keeps which customer returns were opened from a ticket; the triggers, which refuse every change of a row, are written by hand

ALTER TYPE "helpdesk"."ticket_event_kind" ADD VALUE 'return_opened';--> statement-breakpoint
CREATE TABLE "helpdesk"."ticket_returns" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"number" text NOT NULL,
	"opened_by" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ticket_returns_return_key" UNIQUE("tenant_id","return_id")
);
--> statement-breakpoint
CREATE INDEX "ticket_returns_ticket_idx" ON "helpdesk"."ticket_returns" ("tenant_id","ticket_id","opened_at");--> statement-breakpoint
ALTER TABLE "helpdesk"."ticket_returns" ADD CONSTRAINT "ticket_returns_ticket_fkey" FOREIGN KEY ("tenant_id","ticket_id") REFERENCES "helpdesk"."tickets"("tenant_id","id");--> statement-breakpoint
CREATE TRIGGER "ticket_returns_append_only_trigger"
BEFORE UPDATE OR DELETE ON "helpdesk"."ticket_returns"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."refuse_history_change"();--> statement-breakpoint
CREATE TRIGGER "ticket_returns_no_truncate_trigger"
BEFORE TRUNCATE ON "helpdesk"."ticket_returns"
FOR EACH STATEMENT EXECUTE FUNCTION "helpdesk"."refuse_history_change"();
