-- owners: settlement
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0234 keeps the number of a bank account, which a file of the bank must name, and its history

CREATE TABLE "settlement"."bank_account_numbers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"number" text NOT NULL,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_account_numbers_number_check" CHECK ("number" ~ '^[0-9A-Z]{5,34}$')
);
--> statement-breakpoint
CREATE INDEX "bank_account_numbers_bank_account_idx" ON "settlement"."bank_account_numbers" ("tenant_id","legal_entity_id","bank_account_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."bank_account_numbers" ADD CONSTRAINT "bank_account_numbers_bank_account_fkey" FOREIGN KEY ("tenant_id","legal_entity_id","bank_account_id") REFERENCES "settlement"."bank_accounts"("tenant_id","legal_entity_id","bank_account_id");
--> statement-breakpoint
CREATE TRIGGER bank_account_numbers_immutable_trigger
BEFORE UPDATE OR DELETE ON settlement.bank_account_numbers
FOR EACH ROW EXECUTE FUNCTION settlement.protect_bank_evidence();
--> statement-breakpoint
CREATE TRIGGER bank_account_numbers_no_truncate_trigger
BEFORE TRUNCATE ON settlement.bank_account_numbers
FOR EACH STATEMENT EXECUTE FUNCTION settlement.protect_bank_evidence();
