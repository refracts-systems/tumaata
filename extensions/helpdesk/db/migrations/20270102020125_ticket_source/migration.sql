-- owners: helpdesk
-- reviewed: 2027-01-02
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0317: an outside application makes one ticket of one letter

ALTER TABLE "helpdesk"."tickets" ADD COLUMN "source_application_id" uuid;--> statement-breakpoint
ALTER TABLE "helpdesk"."tickets" ADD COLUMN "source_reference" text;--> statement-breakpoint
ALTER TABLE "helpdesk"."tickets" ADD CONSTRAINT "tickets_source_key" UNIQUE("tenant_id","source_application_id","source_reference");--> statement-breakpoint
ALTER TABLE "helpdesk"."tickets" ADD CONSTRAINT "tickets_source_check" CHECK ("source_reference" is null or "source_application_id" is not null);