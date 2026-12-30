-- owner: billing
-- reviewed: 2026-12-28
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0264 lets a legal entity treat the bills of one supplier differently until a day, with a reason; a
--   likeness that was found keeps which exception chose what happened. Rows are only added.

CREATE TABLE "billing"."bill_exceptions" (
	"id" uuid PRIMARY KEY,
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"same_number" text,
	"other_writing" text,
	"one_character" text,
	"same_day_total" text,
	"valid_to" date,
	"reason" text NOT NULL,
	"configured_by" text NOT NULL,
	"configured_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_exceptions_values_check" CHECK ("reason" <> '' and coalesce("same_number" in ('hold', 'refuse'), true) and
        coalesce("other_writing" in ('warn', 'hold', 'refuse'), true) and
        coalesce("one_character" in ('warn', 'hold', 'refuse'), true) and
        coalesce("same_day_total" in ('warn', 'hold', 'refuse'), true)),
	CONSTRAINT "bill_exceptions_content_check" CHECK (("valid_to" is not null) =
        (num_nonnulls("same_number", "other_writing", "one_character", "same_day_total") > 0))
);
--> statement-breakpoint
ALTER TABLE "billing"."bill_lookalikes" ADD COLUMN "exception_id" uuid;--> statement-breakpoint
CREATE INDEX "bill_exceptions_latest_idx" ON "billing"."bill_exceptions" ("tenant_id","legal_entity_id","party_id","id");--> statement-breakpoint
ALTER TABLE "billing"."bill_exceptions" ADD CONSTRAINT "bill_exceptions_party_fkey" FOREIGN KEY ("tenant_id","party_id") REFERENCES "party"."parties"("tenant_id","id");--> statement-breakpoint
CREATE TRIGGER billing_bill_exceptions_immutable_trigger
BEFORE UPDATE OR DELETE ON billing.bill_exceptions
FOR EACH ROW EXECUTE FUNCTION billing.protect_bill_lookalike('bill_exception');
