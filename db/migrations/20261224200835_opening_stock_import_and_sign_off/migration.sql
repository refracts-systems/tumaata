-- owners: accounting, onboarding
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0117 imports opening stock from a file and records who accepted the opening balances

ALTER TYPE "onboarding"."import_object_kind" ADD VALUE 'opening_stock';--> statement-breakpoint
CREATE TABLE "accounting"."migration_sign_offs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"as_of" date NOT NULL,
	"opening_entry_id" uuid NOT NULL,
	"clearing_account_id" uuid NOT NULL,
	"receivable" numeric(24,2) NOT NULL,
	"payable" numeric(24,2) NOT NULL,
	"inventory" numeric(24,2) NOT NULL,
	"note" text NOT NULL,
	"signed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_by" text,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_reason" text,
	CONSTRAINT "migration_sign_offs_note_check" CHECK ("note" ~ '[^[:space:]]'),
	CONSTRAINT "migration_sign_offs_withdrawal_check" CHECK (num_nulls("withdrawn_by", "withdrawn_at", "withdrawn_reason") in (0, 3) and
      ("withdrawn_reason" is null or "withdrawn_reason" ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "migration_sign_offs_standing_key" ON "accounting"."migration_sign_offs" ("tenant_id","legal_entity_id") WHERE "withdrawn_at" is null;--> statement-breakpoint
ALTER TABLE "accounting"."migration_sign_offs" ADD CONSTRAINT "migration_sign_offs_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "accounting"."migration_sign_offs" ADD CONSTRAINT "migration_sign_offs_account_fkey" FOREIGN KEY ("tenant_id","clearing_account_id") REFERENCES "accounting"."accounts"("tenant_id","id");--> statement-breakpoint
-- While a sign-off stands, no path may post to the clearing account it covers.
CREATE FUNCTION accounting.guard_signed_off_clearing() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, accounting
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM accounting.migration_sign_offs s
    JOIN accounting.journal_entries e
      ON e.tenant_id = s.tenant_id AND e.legal_entity_id = s.legal_entity_id
    WHERE s.tenant_id = NEW.tenant_id
      AND s.clearing_account_id = NEW.account_id
      AND s.withdrawn_at IS NULL
      AND e.id = NEW.entry_id
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'migration_signed_off',
      MESSAGE = 'the opening balances were signed off; withdraw the sign-off before posting to clearing';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER journal_lines_signed_off_clearing_trigger
BEFORE INSERT ON accounting.journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting.guard_signed_off_clearing();
--> statement-breakpoint
-- What was signed never changes: a sign-off is only withdrawn, once.
CREATE FUNCTION accounting.keep_migration_sign_offs() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, accounting
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.withdrawn_at IS NULL
    AND (to_jsonb(NEW) - ARRAY['withdrawn_by', 'withdrawn_at', 'withdrawn_reason'])
      = (to_jsonb(OLD) - ARRAY['withdrawn_by', 'withdrawn_at', 'withdrawn_reason'])
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = '23514',
    CONSTRAINT = 'migration_sign_offs_immutable',
    MESSAGE = 'a migration sign-off is only withdrawn, never edited or deleted';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER migration_sign_offs_immutable_trigger
BEFORE UPDATE OR DELETE ON accounting.migration_sign_offs
FOR EACH ROW EXECUTE FUNCTION accounting.keep_migration_sign_offs();
--> statement-breakpoint
CREATE TRIGGER migration_sign_offs_no_truncate_trigger
BEFORE TRUNCATE ON accounting.migration_sign_offs
FOR EACH STATEMENT EXECUTE FUNCTION accounting.keep_migration_sign_offs();
