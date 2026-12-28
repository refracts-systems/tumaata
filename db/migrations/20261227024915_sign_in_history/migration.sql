-- owner: authorization
-- reviewed: 2026-12-27
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: When members signed in or failed to, copied from the identity provider and kept 90 days, and the
--   situation for many failures at once (ADR-0242).

CREATE TYPE "authorization"."sign_in_event_kind" AS ENUM('signed_in', 'password_failed', 'second_factor_failed', 'locked', 'unlocked');--> statement-breakpoint
CREATE TABLE "authorization"."sign_in_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"user_account_id" uuid NOT NULL,
	"kind" "authorization"."sign_in_event_kind" NOT NULL,
	"event_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "sign_in_events_event_key" ON "authorization"."sign_in_events" ("tenant_id","event_id");--> statement-breakpoint
CREATE INDEX "sign_in_events_tenant_idx" ON "authorization"."sign_in_events" ("tenant_id","occurred_at","id");--> statement-breakpoint
CREATE INDEX "sign_in_events_occurred_at_idx" ON "authorization"."sign_in_events" ("occurred_at");--> statement-breakpoint
ALTER TABLE "authorization"."sign_in_events" ADD CONSTRAINT "sign_in_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (("type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'ticket_response_deadline', 'ticket_resolution_deadline', 'payee_account_unconfirmed', 'delivery_difference', 'return_waiting', 'payment_promise_broken', 'delivery_late', 'arrival_late', 'lot_date_near', 'allowance_used', 'recall_quiet') and "legal_entity_id" is not null) or
      ("type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered', 'access_request_waiting', 'emergency_sign_in', 'sign_in_failures') and "legal_entity_id" is null));