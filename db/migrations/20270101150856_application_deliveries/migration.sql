-- owners: integration, messaging
-- reviewed: 2027-01-01
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: What installed applications are told, kept until it is taken, and whose legal entity an event is (ADR-0312).
CREATE TABLE "integration"."application_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"event" text NOT NULL,
	"object" text NOT NULL,
	"object_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"occurred_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_failure" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_deliveries_event_key" UNIQUE("tenant_id","application_id","event_id"),
	CONSTRAINT "application_deliveries_status_check" CHECK ("status" in ('waiting', 'delivered', 'given_up', 'ended')),
	CONSTRAINT "application_deliveries_finished_check" CHECK (("status" = 'waiting') = ("finished_at" is null)),
	CONSTRAINT "application_deliveries_attempts_check" CHECK ("attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "messaging"."event_outbox" ADD COLUMN "legal_entity_id" uuid;--> statement-breakpoint
CREATE INDEX "application_deliveries_due_idx" ON "integration"."application_deliveries" ("next_attempt_at") WHERE "status" = 'waiting';--> statement-breakpoint
CREATE INDEX "application_deliveries_finished_idx" ON "integration"."application_deliveries" ("finished_at");--> statement-breakpoint
ALTER TABLE "integration"."application_deliveries" ADD CONSTRAINT "application_deliveries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;