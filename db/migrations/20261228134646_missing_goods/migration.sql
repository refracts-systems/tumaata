-- owners: accounting, billing
-- reviewed: 2026-12-28
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0263 decides about goods that were billed and never came: a claim on the supplier or a loss, with
--   an account of its own for each, and evidence of what was asked, posted, and undone. No backfill.

ALTER TYPE "accounting"."posting_role" ADD VALUE 'supplier_claim';--> statement-breakpoint
ALTER TYPE "accounting"."posting_role" ADD VALUE 'goods_not_received';--> statement-breakpoint
CREATE TABLE "billing"."missing_goods_clearing_lines" (
	"tenant_id" uuid,
	"clearing_id" uuid,
	"purchase_order_line_id" uuid,
	"quantity" bigint NOT NULL,
	"unit_price" numeric(24,2) NOT NULL,
	CONSTRAINT "missing_goods_clearing_lines_pkey" PRIMARY KEY("tenant_id","clearing_id","purchase_order_line_id"),
	CONSTRAINT "missing_goods_clearing_lines_values_check" CHECK ("quantity" > 0 and "unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "billing"."missing_goods_clearings" (
	"id" uuid PRIMARY KEY,
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"reason" text NOT NULL,
	"value" numeric(24,2) NOT NULL,
	"input_tax" numeric(24,2) NOT NULL,
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"posting_date" date,
	"journal_entry_id" uuid,
	"posted_by" text,
	CONSTRAINT "missing_goods_clearings_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "missing_goods_clearings_values_check" CHECK ("outcome" in ('claim', 'loss') and "reason" <> '' and "value" >= 0 and
        "input_tax" >= 0),
	CONSTRAINT "missing_goods_clearings_posted_check" CHECK (num_nonnulls("posting_date", "journal_entry_id", "posted_by") in (0, 3))
);
--> statement-breakpoint
CREATE TABLE "billing"."missing_goods_undoings" (
	"tenant_id" uuid,
	"undoing_id" uuid,
	"clearing_id" uuid NOT NULL,
	"purchase_order_line_id" uuid,
	"quantity" bigint NOT NULL,
	"cause" text NOT NULL,
	"reason" text,
	"posting_date" date NOT NULL,
	"undone_by" text NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "missing_goods_undoings_pkey" PRIMARY KEY("tenant_id","undoing_id","purchase_order_line_id"),
	CONSTRAINT "missing_goods_undoings_values_check" CHECK ("quantity" > 0 and "cause" in ('arrival', 'credit', 'person') and
        ("cause" = 'person') = ("reason" is not null))
);
--> statement-breakpoint
CREATE INDEX "missing_goods_clearings_entity_idx" ON "billing"."missing_goods_clearings" ("tenant_id","legal_entity_id","created_at");--> statement-breakpoint
CREATE INDEX "missing_goods_clearings_order_idx" ON "billing"."missing_goods_clearings" ("tenant_id","purchase_order_id");--> statement-breakpoint
CREATE INDEX "missing_goods_undoings_line_idx" ON "billing"."missing_goods_undoings" ("tenant_id","clearing_id","purchase_order_line_id");--> statement-breakpoint
ALTER TABLE "billing"."missing_goods_clearing_lines" ADD CONSTRAINT "missing_goods_clearing_lines_clearing_fkey" FOREIGN KEY ("tenant_id","clearing_id") REFERENCES "billing"."missing_goods_clearings"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "billing"."missing_goods_clearings" ADD CONSTRAINT "missing_goods_clearings_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "billing"."missing_goods_undoings" ADD CONSTRAINT "missing_goods_undoings_line_fkey" FOREIGN KEY ("tenant_id","clearing_id","purchase_order_line_id") REFERENCES "billing"."missing_goods_clearing_lines"("tenant_id","clearing_id","purchase_order_line_id");--> statement-breakpoint
CREATE FUNCTION billing.protect_missing_goods()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, billing
AS $$
BEGIN
  -- A clearing changes once, when it is posted.
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'missing_goods_clearings' THEN
    IF OLD.journal_entry_id IS NULL AND NEW.journal_entry_id IS NOT NULL
      AND (to_jsonb(NEW) - 'posting_date' - 'journal_entry_id' - 'posted_by')
        = (to_jsonb(OLD) - 'posting_date' - 'journal_entry_id' - 'posted_by')
    THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'billing_missing_goods_immutable',
    MESSAGE = 'what was decided about missing goods is never changed';
END;
$$;--> statement-breakpoint
CREATE TRIGGER billing_missing_goods_clearings_immutable_trigger
BEFORE UPDATE OR DELETE ON billing.missing_goods_clearings
FOR EACH ROW EXECUTE FUNCTION billing.protect_missing_goods();--> statement-breakpoint
CREATE TRIGGER billing_missing_goods_clearing_lines_immutable_trigger
BEFORE UPDATE OR DELETE ON billing.missing_goods_clearing_lines
FOR EACH ROW EXECUTE FUNCTION billing.protect_missing_goods();--> statement-breakpoint
CREATE TRIGGER billing_missing_goods_undoings_immutable_trigger
BEFORE UPDATE OR DELETE ON billing.missing_goods_undoings
FOR EACH ROW EXECUTE FUNCTION billing.protect_missing_goods();
