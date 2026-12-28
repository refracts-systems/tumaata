-- owners: authorization, situations
-- reviewed: 2026-12-27
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: Who may sign in through the emergency issuer, when, and each time it happened; a sign-in that nobody
--   looked back at is a situation (ADR-0239).

CREATE TABLE "authorization"."emergency_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"user_account_id" uuid NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"reason" text NOT NULL,
	"designated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	CONSTRAINT "emergency_accounts_text_check" CHECK ("issuer" ~ '\S' and "subject" ~ '\S' and "reason" ~ '\S'),
	CONSTRAINT "emergency_accounts_designated_by_check" CHECK ("designated_by" <> "user_account_id"::text),
	CONSTRAINT "emergency_accounts_end_check" CHECK (("ended_at" is null) = ("ended_by" is null))
);
--> statement-breakpoint
CREATE TABLE "authorization"."emergency_sign_ins" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"emergency_account_id" uuid NOT NULL,
	"user_account_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"window_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"justified" boolean,
	"note" text,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	CONSTRAINT "emergency_sign_ins_review_check" CHECK (num_nonnulls("justified", "note", "reviewed_by", "reviewed_at") in (0, 4)
      and coalesce("note", 'x') ~ '\S'),
	CONSTRAINT "emergency_sign_ins_reviewed_by_check" CHECK ("reviewed_by" is null or "reviewed_by" <> "user_account_id"::text)
);
--> statement-breakpoint
CREATE TABLE "authorization"."emergency_windows" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"opened_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" text,
	CONSTRAINT "emergency_windows_reason_check" CHECK ("reason" ~ '\S'),
	CONSTRAINT "emergency_windows_ends_at_check" CHECK ("ends_at" > "created_at" and "ends_at" <= "created_at" + interval '72 hours'),
	CONSTRAINT "emergency_windows_close_check" CHECK (("closed_at" is null) = ("closed_by" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "emergency_accounts_subject_key" ON "authorization"."emergency_accounts" ("tenant_id","issuer","subject") WHERE "ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "emergency_accounts_member_key" ON "authorization"."emergency_accounts" ("tenant_id","user_account_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "emergency_accounts_sign_in_idx" ON "authorization"."emergency_accounts" ("issuer","subject") WHERE "ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "emergency_sign_ins_token_key" ON "authorization"."emergency_sign_ins" ("tenant_id","token_hash");--> statement-breakpoint
CREATE INDEX "emergency_sign_ins_review_idx" ON "authorization"."emergency_sign_ins" ("tenant_id") WHERE "reviewed_at" is null;--> statement-breakpoint
CREATE INDEX "emergency_windows_tenant_idx" ON "authorization"."emergency_windows" ("tenant_id","ends_at");--> statement-breakpoint
ALTER TABLE "authorization"."emergency_accounts" ADD CONSTRAINT "emergency_accounts_member_fkey" FOREIGN KEY ("user_account_id","tenant_id") REFERENCES "authorization"."tenant_memberships"("user_account_id","tenant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."emergency_sign_ins" ADD CONSTRAINT "emergency_sign_ins_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."emergency_windows" ADD CONSTRAINT "emergency_windows_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (("type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'ticket_response_deadline', 'ticket_resolution_deadline', 'payee_account_unconfirmed', 'delivery_difference', 'return_waiting', 'payment_promise_broken', 'delivery_late', 'arrival_late', 'lot_date_near', 'allowance_used', 'recall_quiet') and "legal_entity_id" is not null) or
      ("type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered', 'access_request_waiting', 'emergency_sign_in') and "legal_entity_id" is null));