-- owners: communication, process
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0189 stores the e-mail of a purchase order and adds its send job

CREATE TABLE "communication"."purchase_order_messages" (
	"id" uuid,
	"tenant_id" uuid,
	"purchase_order_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"recipient_address" text NOT NULL,
	"artifact_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"html" text NOT NULL,
	"text" text NOT NULL,
	"content_hash" text NOT NULL,
	"resend_of" uuid,
	"resend_reason" text,
	"requested_by" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"attempt_id" uuid,
	"started_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_order_messages_pkey" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "purchase_order_messages_resend_key" UNIQUE("tenant_id","resend_of"),
	CONSTRAINT "purchase_order_messages_resend_check" CHECK (("resend_of" is null) = ("resend_reason" is null) and
      ("resend_reason" is null or "resend_reason" ~ '[^[:space:]]')),
	CONSTRAINT "purchase_order_messages_content_check" CHECK ("recipient_address" ~ '^[^[:space:]@]+@[^[:space:]@]+$' and
      "subject" ~ '[^[:space:]]' and "html" ~ '[^[:space:]]' and
      "text" ~ '[^[:space:]]' and "content_hash" ~ '^[0-9a-f]{64}$' and
      "requested_by" ~ '[^[:space:]]'),
	CONSTRAINT "purchase_order_messages_attempt_count_check" CHECK ("attempt_count" between 0 and 5),
	CONSTRAINT "purchase_order_messages_status_check" CHECK ("status" in ('queued', 'sending', 'accepted', 'failed', 'reconciling')),
	CONSTRAINT "purchase_order_messages_reason_check" CHECK (("status" in ('failed', 'reconciling')) = ("reason" is not null)),
	CONSTRAINT "purchase_order_messages_attempt_check" CHECK (("attempt_count" = 0) = ("attempt_id" is null) and
      ("attempt_id" is null) = ("started_at" is null) and
      ("status" not in ('sending', 'accepted', 'reconciling') or "attempt_count" > 0))
);
--> statement-breakpoint
CREATE INDEX "purchase_order_messages_order_idx" ON "communication"."purchase_order_messages" ("tenant_id","purchase_order_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_order_messages_in_progress_key" ON "communication"."purchase_order_messages" ("tenant_id","purchase_order_id","recipient_address") WHERE "status" in ('queued', 'sending');--> statement-breakpoint
ALTER TABLE "communication"."purchase_order_messages" ADD CONSTRAINT "purchase_order_messages_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id");--> statement-breakpoint
ALTER TABLE "communication"."purchase_order_messages" ADD CONSTRAINT "purchase_order_messages_resend_fkey" FOREIGN KEY ("tenant_id","resend_of") REFERENCES "communication"."purchase_order_messages"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "process"."jobs" DROP CONSTRAINT "process_jobs_type_check", ADD CONSTRAINT "process_jobs_type_check" CHECK ("job_type" in ('process.order_confirmation.post_commit', 'process.order_cancellation.post_commit', 'process.order_fulfillment.post_commit', 'accounting.financial_operation.submit', 'accounting.financial_operation.reconcile', 'billing.invoice.render', 'communication.invoice.send', 'communication.escalation.notify', 'communication.escalation.send', 'communication.purchase_order.send', 'situations.situation.detect', 'situations.escalation.advance'));