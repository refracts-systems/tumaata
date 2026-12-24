-- owners: localization_id
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0206: the files for Coretax, the tax invoice of each customer invoice with what Coretax made of it, and the unit codes a tenant sets; a file never changes, and a tax invoice only moves forward

CREATE SCHEMA "localization_id";
--> statement-breakpoint
CREATE TABLE "localization_id"."tax_invoice_batches" (
	"id" uuid PRIMARY KEY,
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"request_hash" text NOT NULL,
	"content" text NOT NULL,
	"invoice_count" integer NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_invoice_batches_tenant_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "tax_invoice_batches_count_check" CHECK ("invoice_count" between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "localization_id"."tax_invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"invoice_number" text NOT NULL,
	"invoice_date" date NOT NULL,
	"transaction_code" text NOT NULL,
	"tax_base" numeric(38,2) NOT NULL,
	"tax_amount" numeric(38,2) NOT NULL,
	"status" text DEFAULT 'exported' NOT NULL,
	"authority_number" text,
	"reason" text,
	"resolved_by" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_invoices_status_check" CHECK (case "status"
        when 'exported' then "authority_number" is null and "reason" is null
        when 'numbered' then "authority_number" is not null and "reason" is null
        when 'rejected' then "authority_number" is null and "reason" is not null
        when 'cancelled' then "authority_number" is not null and "reason" is not null
        else false end),
	CONSTRAINT "tax_invoices_authority_number_check" CHECK ("authority_number" ~ '^[0-9]{17}$' and left("authority_number", 2) = "transaction_code"),
	CONSTRAINT "tax_invoices_resolution_check" CHECK (("status" = 'exported') = ("resolved_by" is null) and ("resolved_by" is null) = ("resolved_at" is null))
);
--> statement-breakpoint
CREATE TABLE "localization_id"."unit_codes" (
	"tenant_id" uuid,
	"unit" text,
	"code" text NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unit_codes_pkey" PRIMARY KEY("tenant_id","unit"),
	CONSTRAINT "unit_codes_code_check" CHECK ("code" ~ '^UM[.][0-9]{4}$')
);
--> statement-breakpoint
CREATE INDEX "tax_invoice_batches_entity_idx" ON "localization_id"."tax_invoice_batches" ("tenant_id","legal_entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_invoices_live_key" ON "localization_id"."tax_invoices" ("tenant_id","invoice_id") WHERE "status" in ('exported', 'numbered');--> statement-breakpoint
CREATE UNIQUE INDEX "tax_invoices_authority_number_key" ON "localization_id"."tax_invoices" ("tenant_id","authority_number");--> statement-breakpoint
CREATE INDEX "tax_invoices_entity_idx" ON "localization_id"."tax_invoices" ("tenant_id","legal_entity_id","invoice_date");--> statement-breakpoint
ALTER TABLE "localization_id"."tax_invoices" ADD CONSTRAINT "tax_invoices_batch_fkey" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "localization_id"."tax_invoice_batches"("tenant_id","id");--> statement-breakpoint
CREATE FUNCTION "localization_id"."refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'a tax invoice and its file are never edited or deleted' USING ERRCODE = '23514', CONSTRAINT = 'tax_invoice_immutable'; END; $$;--> statement-breakpoint
CREATE FUNCTION "localization_id"."check_tax_invoice_update"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF (to_jsonb(OLD) - ARRAY['status', 'authority_number', 'reason', 'resolved_by', 'resolved_at']) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['status', 'authority_number', 'reason', 'resolved_by', 'resolved_at']) OR (OLD."status", NEW."status") NOT IN (('exported', 'numbered'), ('exported', 'rejected'), ('numbered', 'cancelled')) OR (OLD."authority_number" IS NOT NULL AND NEW."authority_number" IS DISTINCT FROM OLD."authority_number") THEN RAISE EXCEPTION 'a tax invoice only gets its number, a rejection, or a cancellation' USING ERRCODE = '23514', CONSTRAINT = 'tax_invoice_immutable'; END IF; RETURN NEW; END; $$;--> statement-breakpoint
CREATE TRIGGER "tax_invoices_update_trigger"
BEFORE UPDATE ON "localization_id"."tax_invoices"
FOR EACH ROW EXECUTE FUNCTION "localization_id"."check_tax_invoice_update"();--> statement-breakpoint
CREATE TRIGGER "tax_invoices_delete_trigger"
BEFORE DELETE ON "localization_id"."tax_invoices"
FOR EACH ROW EXECUTE FUNCTION "localization_id"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "tax_invoices_truncate_trigger"
BEFORE TRUNCATE ON "localization_id"."tax_invoices"
FOR EACH STATEMENT EXECUTE FUNCTION "localization_id"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "tax_invoice_batches_kept_trigger"
BEFORE UPDATE OR DELETE ON "localization_id"."tax_invoice_batches"
FOR EACH ROW EXECUTE FUNCTION "localization_id"."refuse_change"();--> statement-breakpoint
CREATE TRIGGER "tax_invoice_batches_truncate_trigger"
BEFORE TRUNCATE ON "localization_id"."tax_invoice_batches"
FOR EACH STATEMENT EXECUTE FUNCTION "localization_id"."refuse_change"();
