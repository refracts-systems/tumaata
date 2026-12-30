-- owner: approvals
-- reviewed: 2026-12-30
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: an approver takes back an own decision until something used it (ADR-0276). Nobody recorded what used the
--   decisions made before this, so all of them count as used.

CREATE TABLE "approvals"."approval_taken_back_decisions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"step_number" integer NOT NULL,
	"decision" text NOT NULL,
	"decided_by" text NOT NULL,
	"on_behalf_of" text,
	"decided_at" timestamp with time zone NOT NULL,
	"decision_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_taken_back_decisions_decision_check" CHECK ("decision" in ('approved', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD COLUMN "acted_on_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "approval_taken_back_decisions_request_idx" ON "approvals"."approval_taken_back_decisions" ("tenant_id","request_id");--> statement-breakpoint
ALTER TABLE "approvals"."approval_taken_back_decisions" ADD CONSTRAINT "approval_taken_back_decisions_step_fkey" FOREIGN KEY ("tenant_id","request_id","step_number") REFERENCES "approvals"."approval_request_steps"("tenant_id","request_id","step_number") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD CONSTRAINT "approval_requests_acted_on_check" CHECK ("acted_on_at" is null or "decided_at" is not null);--> statement-breakpoint
ALTER TABLE "approvals"."approval_questions" DROP CONSTRAINT "approval_questions_end_check", ADD CONSTRAINT "approval_questions_end_check" CHECK (("answer" is null) = ("answered_at" is null) and
        ("closed_as" is null) = ("closed_at" is null) and
        ("answered_at" is null or "closed_at" is null) and
        coalesce("closed_as" in ('taken_back', 'decided', 'withdrawn', 'reopened'), true));--> statement-breakpoint
UPDATE "approvals"."approval_requests" SET "acted_on_at" = "decided_at" WHERE "decided_at" IS NOT NULL;--> statement-breakpoint
CREATE FUNCTION approvals.protect_taken_back_decision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, approvals
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'approvals_taken_back_decision_immutable',
    MESSAGE = 'a decision that was taken back stays as it was written';
END;
$$;--> statement-breakpoint
CREATE TRIGGER approvals_taken_back_decisions_immutable_trigger
BEFORE UPDATE ON approvals.approval_taken_back_decisions
FOR EACH ROW EXECUTE FUNCTION approvals.protect_taken_back_decision();
