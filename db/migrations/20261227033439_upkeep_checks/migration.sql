-- owner: authorization
-- reviewed: 2026-12-27
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: Whether the version of the sign-in system has a known flaw and which secrets are due, found once a day
--   for the whole deployment, and the situation for it (ADR-0243).

CREATE TYPE "authorization"."upkeep_state" AS ENUM('fine', 'soon', 'now');--> statement-breakpoint
CREATE TABLE "authorization"."upkeep_checks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"subject" text NOT NULL CONSTRAINT "upkeep_checks_subject_key" UNIQUE,
	"state" "authorization"."upkeep_state" NOT NULL,
	"current" text,
	"wanted" text,
	"reference" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (("type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'ticket_response_deadline', 'ticket_resolution_deadline', 'payee_account_unconfirmed', 'delivery_difference', 'return_waiting', 'payment_promise_broken', 'delivery_late', 'arrival_late', 'lot_date_near', 'allowance_used', 'recall_quiet') and "legal_entity_id" is not null) or
      ("type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered', 'access_request_waiting', 'emergency_sign_in', 'sign_in_failures', 'upkeep_due') and "legal_entity_id" is null));