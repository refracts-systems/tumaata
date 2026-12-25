-- owners: authorization, situations
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: People ask for a role and somebody else answers; a request that waits is a situation (ADR-0223).

CREATE TYPE "authorization"."access_request_answer" AS ENUM('granted', 'declined', 'withdrawn');--> statement-breakpoint
CREATE TABLE "authorization"."access_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"user_account_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"warehouse_id" uuid,
	"valid_to" date,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answer" "authorization"."access_request_answer",
	"note" text,
	"answered_by" text,
	"answered_at" timestamp with time zone,
	"grant_id" uuid,
	CONSTRAINT "access_requests_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "access_requests_reason_check" CHECK ("reason" ~ '\S'),
	CONSTRAINT "access_requests_warehouse_check" CHECK ("warehouse_id" is null or "legal_entity_id" is not null),
	CONSTRAINT "access_requests_answer_check" CHECK (num_nonnulls("answer", "answered_by", "answered_at") in (0, 3)
      and ("answer" is not null or num_nonnulls("note", "grant_id") = 0)),
	CONSTRAINT "access_requests_answered_by_check" CHECK ("answer" is null
      or ("answer" = 'withdrawn') = ("answered_by" = "user_account_id"::text)),
	CONSTRAINT "access_requests_grant_check" CHECK (("grant_id" is not null) = (coalesce("answer"::text, '') = 'granted')),
	CONSTRAINT "access_requests_decline_check" CHECK (coalesce("answer"::text, '') <> 'declined' or coalesce("note", '') ~ '\S')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "access_requests_waiting_key" ON "authorization"."access_requests" ("tenant_id","user_account_id","role_id",coalesce("warehouse_id", "legal_entity_id", "tenant_id")) WHERE "answered_at" is null;--> statement-breakpoint
CREATE INDEX "access_requests_user_idx" ON "authorization"."access_requests" ("tenant_id","user_account_id");--> statement-breakpoint
ALTER TABLE "authorization"."access_requests" ADD CONSTRAINT "access_requests_role_fkey" FOREIGN KEY ("tenant_id","role_id") REFERENCES "authorization"."roles"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."access_requests" ADD CONSTRAINT "access_requests_grant_fkey" FOREIGN KEY ("tenant_id","grant_id") REFERENCES "authorization"."role_grants"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."access_requests" ADD CONSTRAINT "access_requests_member_fkey" FOREIGN KEY ("user_account_id","tenant_id") REFERENCES "authorization"."tenant_memberships"("user_account_id","tenant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (("type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'ticket_response_deadline', 'ticket_resolution_deadline', 'payee_account_unconfirmed', 'delivery_difference', 'return_waiting', 'payment_promise_broken', 'delivery_late', 'arrival_late') and "legal_entity_id" is not null) or
      ("type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered', 'access_request_waiting') and "legal_entity_id" is null));