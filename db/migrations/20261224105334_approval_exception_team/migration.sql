-- owners: approvals
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0174 lets a policy name a team that is also told when nobody can decide a step

ALTER TABLE "approvals"."approval_policies" ADD COLUMN "exception_team_id" uuid;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policies" ADD COLUMN "exception_team_set_by" text;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policies" ADD CONSTRAINT "approval_policies_exception_team_fkey" FOREIGN KEY ("tenant_id","exception_team_id") REFERENCES "authorization"."teams"("tenant_id","id");