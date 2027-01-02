-- owners: application_reports, situations
-- reviewed: 2027-01-02
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: What an installed application last said about a document, and the situation that it can open (ADR-0315).
CREATE SCHEMA "application_reports";
--> statement-breakpoint
CREATE TABLE "application_reports"."reports" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"number" text NOT NULL,
	"about_type" text NOT NULL,
	"about_id" uuid NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	"title" text,
	"link" text,
	"attention" text,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reports_number_key" UNIQUE("tenant_id","application_id","kind","number"),
	CONSTRAINT "reports_attention_check" CHECK ("attention" in ('low', 'medium', 'high')),
	CONSTRAINT "reports_text_check" CHECK ("number" ~ '[^[:space:]]' and "state" ~ '[^[:space:]]')
);
--> statement-breakpoint
CREATE INDEX "reports_about_idx" ON "application_reports"."reports" ("tenant_id","about_id");--> statement-breakpoint
CREATE INDEX "reports_asking_idx" ON "application_reports"."reports" ("tenant_id","legal_entity_id") WHERE "attention" is not null and "withdrawn_at" is null;--> statement-breakpoint
CREATE INDEX "reports_search_idx" ON "application_reports"."reports" USING gin (system.search_vector(("number" || ' ' || coalesce("title", ''))));--> statement-breakpoint
ALTER TABLE "application_reports"."reports" ADD CONSTRAINT "reports_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (case
        when "type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'payee_account_unconfirmed', 'delivery_difference', 'return_waiting', 'payment_promise_broken', 'delivery_late', 'arrival_late', 'lot_date_near', 'application_report') then "legal_entity_id" is not null
        when "type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered', 'access_request_waiting', 'emergency_access_asked', 'emergency_access_ended', 'emergency_sign_in', 'sign_in_failures', 'upkeep_due') then "legal_entity_id" is null
        else "type" ~ '^[a-z][a-z0-9_]{0,99}$'
      end);