-- owner: settlement
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: mark bank lines that seem to repeat an earlier statement and keep what a person
--   decides about them (ADR-0184). New tables; lines already stored are not marked.

CREATE TABLE "settlement"."bank_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_accounts_scope_key" UNIQUE("tenant_id","legal_entity_id","bank_account_id")
);
--> statement-breakpoint
CREATE TABLE "settlement"."bank_line_repeat_decisions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"decision_number" integer NOT NULL,
	"repeated" boolean NOT NULL,
	"decided_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_line_repeat_decisions_number_key" UNIQUE("tenant_id","line_id","decision_number"),
	CONSTRAINT "bank_line_repeat_decisions_number_check" CHECK ("decision_number" > 0)
);
--> statement-breakpoint
CREATE TABLE "settlement"."bank_line_repeats" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"earlier_line_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_line_repeats_line_key" UNIQUE("tenant_id","line_id"),
	CONSTRAINT "bank_line_repeats_other_line_check" CHECK ("line_id" <> "earlier_line_id")
);
--> statement-breakpoint
ALTER TABLE "settlement"."bank_accounts" ADD CONSTRAINT "bank_accounts_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."bank_accounts" ADD CONSTRAINT "bank_accounts_account_fkey" FOREIGN KEY ("tenant_id","bank_account_id") REFERENCES "accounting"."accounts"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."bank_line_repeat_decisions" ADD CONSTRAINT "bank_line_repeat_decisions_repeat_fkey" FOREIGN KEY ("tenant_id","line_id") REFERENCES "settlement"."bank_line_repeats"("tenant_id","line_id");--> statement-breakpoint
ALTER TABLE "settlement"."bank_line_repeats" ADD CONSTRAINT "bank_line_repeats_line_fkey" FOREIGN KEY ("tenant_id","line_id") REFERENCES "settlement"."bank_statement_lines"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."bank_line_repeats" ADD CONSTRAINT "bank_line_repeats_earlier_line_fkey" FOREIGN KEY ("tenant_id","earlier_line_id") REFERENCES "settlement"."bank_statement_lines"("tenant_id","id");