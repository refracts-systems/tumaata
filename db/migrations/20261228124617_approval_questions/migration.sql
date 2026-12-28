-- owner: approvals
-- reviewed: 2026-12-28
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: whoever can decide a step can ask the requester first (ADR-0257). A question ends once and is not edited.

CREATE TABLE "approvals"."approval_questions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"step_number" integer NOT NULL,
	"asked_by" text NOT NULL,
	"question" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answer" text,
	"answered_at" timestamp with time zone,
	"closed_as" text,
	"closed_at" timestamp with time zone,
	CONSTRAINT "approval_questions_text_check" CHECK ("question" ~ '[^[:space:]]' and ("answer" is null or "answer" ~ '[^[:space:]]')),
	CONSTRAINT "approval_questions_end_check" CHECK (("answer" is null) = ("answered_at" is null) and
        ("closed_as" is null) = ("closed_at" is null) and
        ("answered_at" is null or "closed_at" is null) and
        coalesce("closed_as" in ('taken_back', 'decided', 'withdrawn'), true))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "approval_questions_open_key" ON "approvals"."approval_questions" ("tenant_id","request_id") WHERE "answered_at" is null and "closed_at" is null;--> statement-breakpoint
CREATE INDEX "approval_questions_request_idx" ON "approvals"."approval_questions" ("tenant_id","request_id");--> statement-breakpoint
ALTER TABLE "approvals"."approval_questions" ADD CONSTRAINT "approval_questions_step_fkey" FOREIGN KEY ("tenant_id","request_id","step_number") REFERENCES "approvals"."approval_request_steps"("tenant_id","request_id","step_number") ON DELETE CASCADE;--> statement-breakpoint
CREATE FUNCTION approvals.protect_approval_question()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, approvals
AS $$
BEGIN
  IF OLD.answered_at IS NULL AND OLD.closed_at IS NULL
    AND (NEW.id, NEW.tenant_id, NEW.request_id, NEW.step_number, NEW.asked_by, NEW.question, NEW.created_at)
      = (OLD.id, OLD.tenant_id, OLD.request_id, OLD.step_number, OLD.asked_by, OLD.question, OLD.created_at)
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'approvals_approval_question_immutable',
    MESSAGE = 'a question about an approval ends once and is not edited';
END;
$$;--> statement-breakpoint
CREATE TRIGGER approvals_approval_questions_immutable_trigger
BEFORE UPDATE ON approvals.approval_questions
FOR EACH ROW EXECUTE FUNCTION approvals.protect_approval_question();
