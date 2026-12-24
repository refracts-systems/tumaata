-- owners: helpdesk
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0190 hands tickets from one shift to the next

CREATE TYPE "helpdesk"."handover_status" AS ENUM('sent', 'accepted', 'returned');--> statement-breakpoint
ALTER TYPE "helpdesk"."ticket_event_kind" ADD VALUE 'handed_over';--> statement-breakpoint
CREATE TABLE "helpdesk"."shift_handover_tickets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"handover_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"note" text NOT NULL,
	"waiting" boolean DEFAULT true NOT NULL,
	CONSTRAINT "shift_handover_tickets_handover_ticket_key" UNIQUE("tenant_id","handover_id","ticket_id")
);
--> statement-breakpoint
CREATE TABLE "helpdesk"."shift_handovers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"sender" text NOT NULL,
	"recipient" text NOT NULL,
	"status" "helpdesk"."handover_status" DEFAULT 'sent'::"helpdesk"."handover_status" NOT NULL,
	"reason" text,
	"sent_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "shift_handovers_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "shift_handovers_people_check" CHECK ("sender" <> "recipient"),
	CONSTRAINT "shift_handovers_decided_check" CHECK (("status" = 'sent') = ("decided_at" is null)),
	CONSTRAINT "shift_handovers_reason_check" CHECK (("status" = 'returned') = ("reason" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "shift_handover_tickets_open_key" ON "helpdesk"."shift_handover_tickets" ("tenant_id","ticket_id") WHERE "waiting";--> statement-breakpoint
CREATE INDEX "shift_handovers_recipient_idx" ON "helpdesk"."shift_handovers" ("tenant_id","recipient","sent_at");--> statement-breakpoint
CREATE INDEX "shift_handovers_sender_idx" ON "helpdesk"."shift_handovers" ("tenant_id","sender","sent_at");--> statement-breakpoint
ALTER TABLE "helpdesk"."shift_handover_tickets" ADD CONSTRAINT "shift_handover_tickets_handover_fkey" FOREIGN KEY ("tenant_id","handover_id") REFERENCES "helpdesk"."shift_handovers"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "helpdesk"."shift_handover_tickets" ADD CONSTRAINT "shift_handover_tickets_ticket_fkey" FOREIGN KEY ("tenant_id","ticket_id") REFERENCES "helpdesk"."tickets"("tenant_id","id");