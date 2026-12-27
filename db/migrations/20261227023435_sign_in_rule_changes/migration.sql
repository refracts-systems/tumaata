-- owner: authorization
-- reviewed: 2026-12-27
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: Who changed the sign-in rules from tumaata, and to what. The identity provider keeps the rules and
--   knows only that tumaata changed them (ADR-0241).

CREATE TABLE "authorization"."sign_in_rule_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"second_factor_required" boolean NOT NULL,
	"max_failed_attempts" integer,
	"changed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "sign_in_rule_changes_tenant_idx" ON "authorization"."sign_in_rule_changes" ("tenant_id","id");--> statement-breakpoint
ALTER TABLE "authorization"."sign_in_rule_changes" ADD CONSTRAINT "sign_in_rule_changes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;