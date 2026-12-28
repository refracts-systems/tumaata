-- owners: authorization, situations
-- reviewed: 2026-12-27
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: A person can ask for emergency access, and each request made with it is kept for its review. Situations
--   tell of both (ADR-0245).

CREATE TABLE "authorization"."emergency_actions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"capability" text NOT NULL,
	"request_id" uuid NOT NULL,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "authorization"."access_requests" ADD COLUMN "emergency_hours" integer;--> statement-breakpoint
DROP INDEX "authorization"."access_requests_waiting_key";--> statement-breakpoint
CREATE UNIQUE INDEX "access_requests_waiting_key" ON "authorization"."access_requests" ("tenant_id","user_account_id","role_id",coalesce("warehouse_id", "legal_entity_id", "tenant_id"),("emergency_hours" is not null)) WHERE "answered_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "emergency_actions_request_key" ON "authorization"."emergency_actions" ("tenant_id","grant_id","request_id","capability");--> statement-breakpoint
ALTER TABLE "authorization"."emergency_actions" ADD CONSTRAINT "emergency_actions_grant_fkey" FOREIGN KEY ("tenant_id","grant_id") REFERENCES "authorization"."role_grants"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."access_requests" ADD CONSTRAINT "access_requests_emergency_check" CHECK ("emergency_hours" is null or ("emergency_hours" between 1 and 72 and "valid_to" is null));--> statement-breakpoint
ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (("type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'ticket_response_deadline', 'ticket_resolution_deadline', 'payee_account_unconfirmed', 'delivery_difference', 'return_waiting', 'payment_promise_broken', 'delivery_late', 'arrival_late', 'lot_date_near', 'allowance_used', 'recall_quiet') and "legal_entity_id" is not null) or
      ("type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered', 'access_request_waiting', 'emergency_access_asked', 'emergency_access_ended', 'emergency_sign_in', 'sign_in_failures', 'upkeep_due') and "legal_entity_id" is null));