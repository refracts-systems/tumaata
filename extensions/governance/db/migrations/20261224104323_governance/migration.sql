-- owners: governance
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4, with the triggers added by hand
-- rationale: ADR-0134 keeps board decisions, restricted notes, their lists, and every read of them

CREATE SCHEMA "governance";
--> statement-breakpoint
CREATE TYPE "governance"."decision_status" AS ENUM('requested', 'approved', 'rejected', 'withdrawn');--> statement-breakpoint
CREATE TYPE "governance"."read_outcome" AS ENUM('read', 'denied');--> statement-breakpoint
CREATE TYPE "governance"."read_target" AS ENUM('note', 'decision', 'read_log');--> statement-breakpoint
CREATE TABLE "governance"."decision_records" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"number" text NOT NULL,
	"title" text NOT NULL,
	"request" text NOT NULL,
	"reason" text NOT NULL,
	"if_approved" text NOT NULL,
	"if_rejected" text NOT NULL,
	"status" "governance"."decision_status" DEFAULT 'requested'::"governance"."decision_status" NOT NULL,
	"requested_by" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_by" text,
	"closed_at" timestamp with time zone,
	"supersedes_id" uuid,
	CONSTRAINT "decision_records_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "decision_records_number_key" UNIQUE("tenant_id","legal_entity_id","number"),
	CONSTRAINT "decision_records_title_check" CHECK ("title" ~ '[^[:space:]]'),
	CONSTRAINT "decision_records_request_check" CHECK ("request" ~ '[^[:space:]]'),
	CONSTRAINT "decision_records_reason_check" CHECK ("reason" ~ '[^[:space:]]'),
	CONSTRAINT "decision_records_if_approved_check" CHECK ("if_approved" ~ '[^[:space:]]'),
	CONSTRAINT "decision_records_if_rejected_check" CHECK ("if_rejected" ~ '[^[:space:]]'),
	CONSTRAINT "decision_records_closed_check" CHECK (("status" = 'requested') = ("closed_at" is null) and
      ("closed_at" is null) = ("closed_by" is null))
);
--> statement-breakpoint
CREATE TABLE "governance"."note_readers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"note_id" uuid NOT NULL,
	"user_account_id" text NOT NULL,
	"added_by" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_by" text,
	"removed_at" timestamp with time zone,
	CONSTRAINT "note_readers_removed_check" CHECK (("removed_at" is null) = ("removed_by" is null))
);
--> statement-breakpoint
CREATE TABLE "governance"."read_log" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"reader" text NOT NULL,
	"target" "governance"."read_target" NOT NULL,
	"target_id" uuid,
	"outcome" "governance"."read_outcome" NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "read_log_target_check" CHECK (("target" = 'read_log') = ("target_id" is null))
);
--> statement-breakpoint
CREATE TABLE "governance"."restricted_notes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"author" text NOT NULL,
	"subject_type" text,
	"subject_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "restricted_notes_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "restricted_notes_title_check" CHECK ("title" ~ '[^[:space:]]'),
	CONSTRAINT "restricted_notes_body_check" CHECK ("body" ~ '[^[:space:]]'),
	CONSTRAINT "restricted_notes_subject_check" CHECK (("subject_type" is null) = ("subject_id" is null))
);
--> statement-breakpoint
CREATE INDEX "decision_records_status_idx" ON "governance"."decision_records" ("tenant_id","status","requested_at");--> statement-breakpoint
CREATE UNIQUE INDEX "note_readers_current_key" ON "governance"."note_readers" ("tenant_id","note_id","user_account_id") WHERE "removed_at" is null;--> statement-breakpoint
CREATE INDEX "note_readers_user_idx" ON "governance"."note_readers" ("tenant_id","user_account_id") WHERE "removed_at" is null;--> statement-breakpoint
CREATE INDEX "read_log_tenant_idx" ON "governance"."read_log" ("tenant_id","occurred_at");--> statement-breakpoint
CREATE INDEX "read_log_target_idx" ON "governance"."read_log" ("tenant_id","target_id","occurred_at");--> statement-breakpoint
ALTER TABLE "governance"."decision_records" ADD CONSTRAINT "decision_records_supersedes_fkey" FOREIGN KEY ("tenant_id","supersedes_id") REFERENCES "governance"."decision_records"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "governance"."note_readers" ADD CONSTRAINT "note_readers_note_fkey" FOREIGN KEY ("tenant_id","note_id") REFERENCES "governance"."restricted_notes"("tenant_id","id");--> statement-breakpoint
CREATE FUNCTION "governance"."refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'governance rows are kept as written' USING ERRCODE = '55000'; END; $$;--> statement-breakpoint
CREATE FUNCTION "governance"."guard_decision_update"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.status <> 'requested' OR (to_jsonb(NEW) - 'status' - 'closed_by' - 'closed_at') <> (to_jsonb(OLD) - 'status' - 'closed_by' - 'closed_at') THEN RAISE EXCEPTION 'a decision record is fixed once requested and final once closed' USING ERRCODE = '55000'; END IF; RETURN NEW; END; $$;--> statement-breakpoint
CREATE FUNCTION "governance"."guard_reader_update"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.removed_at IS NOT NULL OR (to_jsonb(NEW) - 'removed_by' - 'removed_at') <> (to_jsonb(OLD) - 'removed_by' - 'removed_at') THEN RAISE EXCEPTION 'a change of a note list is kept as written' USING ERRCODE = '55000'; END IF; RETURN NEW; END; $$;--> statement-breakpoint
CREATE TRIGGER "decision_records_update_trigger"
BEFORE UPDATE ON "governance"."decision_records"
FOR EACH ROW EXECUTE FUNCTION "governance"."guard_decision_update"();--> statement-breakpoint
CREATE TRIGGER "note_readers_update_trigger"
BEFORE UPDATE ON "governance"."note_readers"
FOR EACH ROW EXECUTE FUNCTION "governance"."guard_reader_update"();--> statement-breakpoint
CREATE TRIGGER "decision_records_kept_trigger"
BEFORE DELETE ON "governance"."decision_records"
FOR EACH ROW EXECUTE FUNCTION "governance"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "decision_records_no_truncate_trigger"
BEFORE TRUNCATE ON "governance"."decision_records"
FOR EACH STATEMENT EXECUTE FUNCTION "governance"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "note_readers_kept_trigger"
BEFORE DELETE ON "governance"."note_readers"
FOR EACH ROW EXECUTE FUNCTION "governance"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "note_readers_no_truncate_trigger"
BEFORE TRUNCATE ON "governance"."note_readers"
FOR EACH STATEMENT EXECUTE FUNCTION "governance"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "restricted_notes_kept_trigger"
BEFORE UPDATE OR DELETE ON "governance"."restricted_notes"
FOR EACH ROW EXECUTE FUNCTION "governance"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "restricted_notes_no_truncate_trigger"
BEFORE TRUNCATE ON "governance"."restricted_notes"
FOR EACH STATEMENT EXECUTE FUNCTION "governance"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "read_log_kept_trigger"
BEFORE UPDATE OR DELETE ON "governance"."read_log"
FOR EACH ROW EXECUTE FUNCTION "governance"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "read_log_no_truncate_trigger"
BEFORE TRUNCATE ON "governance"."read_log"
FOR EACH STATEMENT EXECUTE FUNCTION "governance"."refuse_change"();
