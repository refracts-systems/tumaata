-- owners: approvals, authorization
-- reviewed: 2026-12-30
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: every change of a rule keeps what it was, what it became, and why (ADR-0277). Earlier changes have no
--   reason, so nothing is filled in. A row is history: it is never changed, deleted, or truncated.

CREATE TABLE "authorization"."rule_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"rule" text NOT NULL,
	"subject" text,
	"legal_entity_id" uuid,
	"before" jsonb,
	"after" jsonb,
	"reason" text NOT NULL,
	"reference" text,
	"changed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rule_changes_rule_check" CHECK ("rule" ~ '^[a-z][a-z0-9_.]*$'),
	CONSTRAINT "rule_changes_reason_check" CHECK ("reason" ~ '[^[:space:]]'),
	CONSTRAINT "rule_changes_reference_check" CHECK ("reference" ~* '^https://'),
	CONSTRAINT "rule_changes_values_check" CHECK ("before" is distinct from "after")
);
--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_drafts" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_drafts" ADD COLUMN "reference" text;--> statement-breakpoint
CREATE INDEX "rule_changes_tenant_idx" ON "authorization"."rule_changes" ("tenant_id","id");--> statement-breakpoint
ALTER TABLE "authorization"."rule_changes" ADD CONSTRAINT "rule_changes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id");--> statement-breakpoint
CREATE FUNCTION "authorization".protect_rule_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'rule_changes_immutable',
    MESSAGE = 'the history of a rule stays as it was written';
END;
$$;--> statement-breakpoint
CREATE TRIGGER rule_changes_immutable_trigger
BEFORE UPDATE OR DELETE ON "authorization".rule_changes
FOR EACH ROW EXECUTE FUNCTION "authorization".protect_rule_change();--> statement-breakpoint
CREATE TRIGGER rule_changes_no_truncate_trigger
BEFORE TRUNCATE ON "authorization".rule_changes
FOR EACH STATEMENT EXECUTE FUNCTION "authorization".protect_rule_change();
