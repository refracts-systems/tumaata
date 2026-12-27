-- owner: authorization
-- reviewed: 2026-12-27
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: An administrator chooses who needs a second factor and when an account is paused or locked. How people
--   signed in, their failures, and the locks are kept for the whole deployment, because the identity provider has one
--   account for all tenants (ADR-0244).

CREATE TYPE "authorization"."second_factor_scope" AS ENUM('nobody', 'some', 'everyone');--> statement-breakpoint
CREATE TABLE "authorization"."sign_in_failures" (
	"event_id" text PRIMARY KEY,
	"subject" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "authorization"."sign_in_locks" (
	"subject" text PRIMARY KEY,
	"user_account_id" uuid,
	"pauses" integer DEFAULT 0 NOT NULL,
	"locked_at" timestamp with time zone,
	"opens_at" timestamp with time zone,
	"opened_by" text,
	"failures_from" timestamp with time zone,
	"locks_from" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "authorization"."sign_in_sessions" (
	"id" text PRIMARY KEY,
	"provider_session_id" text NOT NULL,
	"second_factor" boolean NOT NULL,
	"ip_address" inet,
	"signed_in_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "authorization"."sign_in_rule_changes" ADD COLUMN "second_factor" "authorization"."second_factor_scope";--> statement-breakpoint
UPDATE "authorization"."sign_in_rule_changes" SET "second_factor" = CASE WHEN "second_factor_required" THEN 'everyone' ELSE 'nobody' END::"authorization"."second_factor_scope";--> statement-breakpoint
ALTER TABLE "authorization"."sign_in_rule_changes" ALTER COLUMN "second_factor" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "authorization"."sign_in_rule_changes" ADD COLUMN "team_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "authorization"."sign_in_rule_changes" ADD COLUMN "role_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "authorization"."sign_in_rule_changes" ADD COLUMN "trusted_networks" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "authorization"."sign_in_rule_changes" ADD COLUMN "lock_after" integer;--> statement-breakpoint
UPDATE "authorization"."sign_in_rule_changes" SET "lock_after" = greatest("max_failed_attempts", 35) WHERE "max_failed_attempts" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "authorization"."sign_in_rule_changes" DROP COLUMN "second_factor_required";--> statement-breakpoint
CREATE INDEX "sign_in_failures_subject_idx" ON "authorization"."sign_in_failures" ("subject","occurred_at");--> statement-breakpoint
CREATE INDEX "sign_in_locks_user_account_id_idx" ON "authorization"."sign_in_locks" ("user_account_id");--> statement-breakpoint
CREATE INDEX "sign_in_sessions_signed_in_at_idx" ON "authorization"."sign_in_sessions" ("signed_in_at");--> statement-breakpoint
ALTER TABLE "authorization"."sign_in_locks" ADD CONSTRAINT "sign_in_locks_user_account_id_fkey" FOREIGN KEY ("user_account_id") REFERENCES "identity"."user_accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."sign_in_rule_changes" ADD CONSTRAINT "sign_in_rule_changes_attempts_check" CHECK (("max_failed_attempts" is null) = ("lock_after" is null)
      and "lock_after" >= "max_failed_attempts");