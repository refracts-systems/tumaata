-- owners: helpdesk
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0190 derives the priority of a ticket from its impact and urgency

CREATE TYPE "helpdesk"."ticket_level" AS ENUM('high', 'medium', 'low');--> statement-breakpoint
ALTER TABLE "helpdesk"."tickets" ADD COLUMN "impact" "helpdesk"."ticket_level";--> statement-breakpoint
ALTER TABLE "helpdesk"."tickets" ADD COLUMN "urgency" "helpdesk"."ticket_level";--> statement-breakpoint
ALTER TABLE "helpdesk"."tickets" ADD CONSTRAINT "tickets_impact_urgency_check" CHECK (("impact" is null) = ("urgency" is null));