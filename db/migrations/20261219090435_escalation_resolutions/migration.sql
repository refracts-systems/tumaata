-- owners: communication
-- reviewed: 2026-12-19
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0141 leaves failed and unconfirmed escalation e-mail to an operator, whose decision is recorded

CREATE TABLE "communication"."escalation_resolutions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"resolution" text NOT NULL,
	"resolved_by" text NOT NULL,
	"session_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "escalation_resolutions_message_key" UNIQUE("tenant_id","message_id"),
	CONSTRAINT "escalation_resolutions_value_check" CHECK ("resolution" in ('delivered', 'informed', 'closed')),
	CONSTRAINT "escalation_resolutions_actor_check" CHECK ("resolved_by" ~ '[^[:space:]]' and "session_id" ~ '[^[:space:]]')
);
--> statement-breakpoint
ALTER TABLE "communication"."escalation_messages" ADD CONSTRAINT "escalation_messages_tenant_key" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "communication"."escalation_resolutions" ADD CONSTRAINT "escalation_resolutions_message_fkey" FOREIGN KEY ("tenant_id","message_id") REFERENCES "communication"."escalation_messages"("tenant_id","id");