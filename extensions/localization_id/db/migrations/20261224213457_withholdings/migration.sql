-- owners: localization_id
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0207: tax objects with their rates by date, the income tax withheld from supplier bills, and the bill lines it covers; a withholding only gets its certificate number and a cancellation

CREATE TABLE "localization_id"."withholding_lines" (
	"tenant_id" uuid,
	"withholding_id" uuid,
	"bill_line_id" uuid,
	"live" boolean DEFAULT true NOT NULL,
	CONSTRAINT "withholding_lines_pkey" PRIMARY KEY("tenant_id","withholding_id","bill_line_id")
);
--> statement-breakpoint
CREATE TABLE "localization_id"."withholding_objects" (
	"tenant_id" uuid,
	"code" text,
	"effective_from" date,
	"name" text NOT NULL,
	"rate" numeric(7,4) NOT NULL,
	"doubled_without_number" boolean NOT NULL,
	"account_id" uuid NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "withholding_objects_pkey" PRIMARY KEY("tenant_id","code","effective_from"),
	CONSTRAINT "withholding_objects_code_check" CHECK ("code" ~ '^[0-9]{2}-[0-9]{3}-[0-9]{2}$'),
	CONSTRAINT "withholding_objects_rate_check" CHECK ("rate" > 0 and "rate" <= 50)
);
--> statement-breakpoint
CREATE TABLE "localization_id"."withholdings" (
	"id" uuid PRIMARY KEY,
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"number" text NOT NULL,
	"request_hash" text NOT NULL,
	"bill_id" uuid NOT NULL,
	"bill_number" text NOT NULL,
	"party_id" uuid NOT NULL,
	"withheld_on" date NOT NULL,
	"object_code" text NOT NULL,
	"object_name" text NOT NULL,
	"base" numeric(38,2) NOT NULL,
	"rate" numeric(7,4) NOT NULL,
	"amount" numeric(38,2) NOT NULL,
	"account_id" uuid NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"certificate_number" text,
	"cancelled_on" date,
	"cancel_reason" text,
	"cancel_journal_entry_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "withholdings_tenant_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "withholdings_number_key" UNIQUE("tenant_id","legal_entity_id","number"),
	CONSTRAINT "withholdings_amount_check" CHECK ("amount" > 0 and "amount" = trunc("amount") and "amount" <= "base"),
	CONSTRAINT "withholdings_cancel_check" CHECK (num_nulls("cancelled_on", "cancel_reason", "cancel_journal_entry_id") in (0, 3) and ("cancelled_on" is null or "cancelled_on" >= "withheld_on"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "withholding_lines_live_key" ON "localization_id"."withholding_lines" ("tenant_id","bill_line_id") WHERE "live";--> statement-breakpoint
CREATE UNIQUE INDEX "withholdings_certificate_key" ON "localization_id"."withholdings" ("tenant_id","certificate_number");--> statement-breakpoint
CREATE INDEX "withholdings_entity_idx" ON "localization_id"."withholdings" ("tenant_id","legal_entity_id","withheld_on");--> statement-breakpoint
CREATE INDEX "withholdings_bill_idx" ON "localization_id"."withholdings" ("tenant_id","bill_id");--> statement-breakpoint
ALTER TABLE "localization_id"."withholding_lines" ADD CONSTRAINT "withholding_lines_withholding_fkey" FOREIGN KEY ("tenant_id","withholding_id") REFERENCES "localization_id"."withholdings"("tenant_id","id");--> statement-breakpoint
CREATE FUNCTION "localization_id"."refuse_withholding_change"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'withheld tax is never edited or deleted' USING ERRCODE = '23514', CONSTRAINT = 'withholding_immutable'; END; $$;--> statement-breakpoint
CREATE FUNCTION "localization_id"."check_withholding_update"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF (to_jsonb(OLD) - ARRAY['certificate_number', 'cancelled_on', 'cancel_reason', 'cancel_journal_entry_id']) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['certificate_number', 'cancelled_on', 'cancel_reason', 'cancel_journal_entry_id']) OR OLD."cancelled_on" IS NOT NULL OR (OLD."certificate_number" IS NOT NULL AND NEW."certificate_number" IS DISTINCT FROM OLD."certificate_number") THEN RAISE EXCEPTION 'withheld tax only gets a certificate number and a cancellation' USING ERRCODE = '23514', CONSTRAINT = 'withholding_immutable'; END IF; RETURN NEW; END; $$;--> statement-breakpoint
CREATE FUNCTION "localization_id"."check_withholding_line_update"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF (to_jsonb(OLD) - 'live') IS DISTINCT FROM (to_jsonb(NEW) - 'live') OR (NEW."live" AND NOT OLD."live") THEN RAISE EXCEPTION 'a line of withheld tax is only released' USING ERRCODE = '23514', CONSTRAINT = 'withholding_immutable'; END IF; RETURN NEW; END; $$;--> statement-breakpoint
CREATE TRIGGER "withholdings_update_trigger"
BEFORE UPDATE ON "localization_id"."withholdings"
FOR EACH ROW EXECUTE FUNCTION "localization_id"."check_withholding_update"();--> statement-breakpoint
CREATE TRIGGER "withholdings_delete_trigger"
BEFORE DELETE ON "localization_id"."withholdings"
FOR EACH ROW EXECUTE FUNCTION "localization_id"."refuse_withholding_change"();--> statement-breakpoint
CREATE TRIGGER "withholdings_truncate_trigger"
BEFORE TRUNCATE ON "localization_id"."withholdings"
FOR EACH STATEMENT EXECUTE FUNCTION "localization_id"."refuse_withholding_change"();--> statement-breakpoint
CREATE TRIGGER "withholding_lines_update_trigger"
BEFORE UPDATE ON "localization_id"."withholding_lines"
FOR EACH ROW EXECUTE FUNCTION "localization_id"."check_withholding_line_update"();--> statement-breakpoint
CREATE TRIGGER "withholding_lines_delete_trigger"
BEFORE DELETE ON "localization_id"."withholding_lines"
FOR EACH ROW EXECUTE FUNCTION "localization_id"."refuse_withholding_change"();--> statement-breakpoint
CREATE TRIGGER "withholding_lines_truncate_trigger"
BEFORE TRUNCATE ON "localization_id"."withholding_lines"
FOR EACH STATEMENT EXECUTE FUNCTION "localization_id"."refuse_withholding_change"();
