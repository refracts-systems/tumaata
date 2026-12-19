-- owners: communication, process
-- reviewed: 2026-12-19
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0141 sends one e-mail per escalation level and recipient with bounded attempts

CREATE TABLE "communication"."escalation_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"situation_id" uuid NOT NULL,
	"escalation_level" integer NOT NULL,
	"recipient_id" text NOT NULL,
	"recipient_address" text,
	"artifact_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"html" text NOT NULL,
	"text" text NOT NULL,
	"escalated_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"attempt_id" uuid,
	"started_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "escalation_messages_recipient_key" UNIQUE("tenant_id","situation_id","escalation_level","recipient_id"),
	CONSTRAINT "escalation_messages_level_check" CHECK ("escalation_level" in (1, 2)),
	CONSTRAINT "escalation_messages_recipient_check" CHECK ("recipient_id" ~ '[^[:space:]]'),
	CONSTRAINT "escalation_messages_content_check" CHECK ("subject" ~ '[^[:space:]]' and "html" ~ '[^[:space:]]' and "text" ~ '[^[:space:]]'),
	CONSTRAINT "escalation_messages_attempt_count_check" CHECK ("attempt_count" between 0 and 5),
	CONSTRAINT "escalation_messages_status_check" CHECK ("status" in ('queued', 'sending', 'accepted', 'skipped', 'failed', 'reconciling')),
	CONSTRAINT "escalation_messages_address_check" CHECK (("status" = 'skipped') = ("recipient_address" is null)),
	CONSTRAINT "escalation_messages_reason_check" CHECK (("status" in ('skipped', 'failed', 'reconciling')) = ("reason" is not null)),
	CONSTRAINT "escalation_messages_attempt_check" CHECK (("attempt_count" = 0) = ("attempt_id" is null) and
      ("attempt_id" is null) = ("started_at" is null) and
      ("status" not in ('sending', 'accepted', 'reconciling') or "attempt_count" > 0))
);
--> statement-breakpoint
CREATE INDEX "escalation_messages_status_idx" ON "communication"."escalation_messages" ("tenant_id","status","id");--> statement-breakpoint
ALTER TABLE "communication"."escalation_messages" ADD CONSTRAINT "escalation_messages_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id");--> statement-breakpoint
ALTER TABLE "process"."jobs" DROP CONSTRAINT "process_jobs_type_check", ADD CONSTRAINT "process_jobs_type_check" CHECK ("job_type" in ('process.order_confirmation.post_commit', 'process.order_cancellation.post_commit', 'process.order_fulfillment.post_commit', 'accounting.financial_operation.submit', 'accounting.financial_operation.reconcile', 'billing.invoice.render', 'communication.invoice.send', 'communication.escalation.notify', 'communication.escalation.send', 'situations.situation.detect', 'situations.escalation.advance'));