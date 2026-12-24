-- owners: helpdesk
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0190 raises a ticket to a second and third tier

ALTER TYPE "helpdesk"."ticket_event_kind" ADD VALUE 'raised';--> statement-breakpoint
ALTER TYPE "helpdesk"."ticket_event_kind" ADD VALUE 'returned';--> statement-breakpoint
ALTER TABLE "helpdesk"."ticket_events" ADD COLUMN "tier" smallint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "helpdesk"."tickets" ADD COLUMN "tier" smallint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "helpdesk"."tickets" ADD CONSTRAINT "tickets_tier_check" CHECK ("tier" between 1 and 3);