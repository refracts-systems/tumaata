-- owners: approvals
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0195 lets a step test measures beside the amount, which a request keeps as submitted

ALTER TABLE "approvals"."approval_policy_steps" ADD COLUMN "tests" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals"."approval_request_steps" ADD COLUMN "decision_reason" text;--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD COLUMN "measures" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_steps" ALTER COLUMN "above" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals"."approval_request_steps" ADD CONSTRAINT "approval_request_steps_reason_check" CHECK ("decision_reason" is null or "decided_by" is not null);--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_steps" DROP CONSTRAINT "approval_policy_steps_range_check", ADD CONSTRAINT "approval_policy_steps_range_check" CHECK ("up_to" is null or ("above" is not null and "up_to" > "above"));