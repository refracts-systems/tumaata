-- owners: communication, process
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0201 reminds customers in reviewed runs, with holds and a policy per legal entity

CREATE TABLE "communication"."reminder_holds" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"invoice_id" uuid,
	"kind" text NOT NULL,
	"until" date,
	"reason" text NOT NULL,
	"set_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_by" text,
	"released_at" timestamp with time zone,
	CONSTRAINT "reminder_holds_kind_check" CHECK ("kind" in ('disputed', 'promised', 'postponed') and
      ("kind" <> 'promised' or "until" is not null) and "reason" ~ '[^[:space:]]'),
	CONSTRAINT "reminder_holds_release_check" CHECK (("released_by" is null) = ("released_at" is null))
);
--> statement-breakpoint
CREATE TABLE "communication"."reminder_items" (
	"tenant_id" uuid,
	"message_id" uuid,
	"invoice_id" uuid,
	"number" text,
	"due_date" date,
	"amount" numeric(24,2),
	"level" smallint,
	"left_out" text,
	CONSTRAINT "reminder_items_pkey" PRIMARY KEY("tenant_id","message_id","invoice_id"),
	CONSTRAINT "reminder_items_left_out_check" CHECK ("left_out" in ('held', 'too-early', 'no-longer-overdue') and "amount" is null or
      "left_out" is null and ("amount" is null) = ("level" is null))
);
--> statement-breakpoint
CREATE TABLE "communication"."reminder_messages" (
	"id" uuid,
	"tenant_id" uuid,
	"run_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"recipient_address" text NOT NULL,
	"artifact_id" uuid NOT NULL,
	"level" smallint,
	"subject" text,
	"html" text,
	"text" text,
	"status" text NOT NULL,
	"reason" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"attempt_id" uuid,
	"started_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_messages_pkey" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "reminder_messages_customer_key" UNIQUE("tenant_id","run_id","party_id"),
	CONSTRAINT "reminder_messages_attempt_count_check" CHECK ("attempt_count" between 0 and 5),
	CONSTRAINT "reminder_messages_status_check" CHECK ("status" in ('queued', 'sending', 'accepted', 'skipped', 'failed', 'reconciling')),
	CONSTRAINT "reminder_messages_reason_check" CHECK (("status" in ('skipped', 'failed', 'reconciling')) = ("reason" is not null)),
	CONSTRAINT "reminder_messages_attempt_check" CHECK (("attempt_count" = 0) = ("attempt_id" is null) and
      ("attempt_id" is null) = ("started_at" is null) and
      ("status" not in ('sending', 'accepted', 'reconciling') or
        ("attempt_count" > 0 and num_nulls("level", "subject", "html", "text") = 0)))
);
--> statement-breakpoint
CREATE TABLE "communication"."reminder_policies" (
	"tenant_id" uuid,
	"legal_entity_id" uuid,
	"level_from_days" integer[] NOT NULL,
	"interval_days" integer NOT NULL,
	"set_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_policies_pkey" PRIMARY KEY("tenant_id","legal_entity_id"),
	CONSTRAINT "reminder_policies_value_check" CHECK (cardinality("level_from_days") between 1 and 3 and "interval_days" between 1 and 365)
);
--> statement-breakpoint
CREATE TABLE "communication"."reminder_runs" (
	"id" uuid,
	"tenant_id" uuid,
	"legal_entity_id" uuid NOT NULL,
	"as_of" date NOT NULL,
	"content_hash" text NOT NULL,
	"started_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_runs_pkey" PRIMARY KEY("tenant_id","id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_holds_customer_key" ON "communication"."reminder_holds" ("tenant_id","legal_entity_id","party_id") WHERE "invoice_id" is null and "released_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_holds_invoice_key" ON "communication"."reminder_holds" ("tenant_id","invoice_id") WHERE "invoice_id" is not null and "released_at" is null;--> statement-breakpoint
CREATE INDEX "reminder_items_invoice_idx" ON "communication"."reminder_items" ("tenant_id","invoice_id");--> statement-breakpoint
CREATE INDEX "reminder_messages_party_idx" ON "communication"."reminder_messages" ("tenant_id","legal_entity_id","party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_messages_in_progress_key" ON "communication"."reminder_messages" ("tenant_id","legal_entity_id","party_id") WHERE "status" in ('queued', 'sending');--> statement-breakpoint
CREATE INDEX "reminder_runs_legal_entity_idx" ON "communication"."reminder_runs" ("tenant_id","legal_entity_id","id");--> statement-breakpoint
ALTER TABLE "communication"."reminder_holds" ADD CONSTRAINT "reminder_holds_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "communication"."reminder_holds" ADD CONSTRAINT "reminder_holds_party_fkey" FOREIGN KEY ("tenant_id","party_id") REFERENCES "party"."parties"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "communication"."reminder_items" ADD CONSTRAINT "reminder_items_message_fkey" FOREIGN KEY ("tenant_id","message_id") REFERENCES "communication"."reminder_messages"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "communication"."reminder_messages" ADD CONSTRAINT "reminder_messages_run_fkey" FOREIGN KEY ("tenant_id","run_id") REFERENCES "communication"."reminder_runs"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "communication"."reminder_policies" ADD CONSTRAINT "reminder_policies_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "communication"."reminder_runs" ADD CONSTRAINT "reminder_runs_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "process"."jobs" DROP CONSTRAINT "process_jobs_type_check", ADD CONSTRAINT "process_jobs_type_check" CHECK ("job_type" in ('process.order_confirmation.post_commit', 'process.order_cancellation.post_commit', 'process.order_fulfillment.post_commit', 'accounting.financial_operation.submit', 'accounting.financial_operation.reconcile', 'billing.invoice.render', 'communication.invoice.send', 'communication.escalation.notify', 'communication.escalation.send', 'communication.purchase_order.send', 'communication.reminder.send', 'situations.situation.detect', 'situations.escalation.advance'));