-- owners: inventory
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0217: a lot keeps its production date and the supplier's number, and its facts change only with a recorded correction

CREATE TABLE "inventory"."lot_corrections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"expiry_date_before" date,
	"produced_on_before" date,
	"supplier_lot_before" text,
	"reason" text NOT NULL,
	"corrected_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lot_corrections_reason_check" CHECK ("reason" ~ '[^[:space:]]')
);
--> statement-breakpoint
ALTER TABLE "inventory"."lots" ADD COLUMN "produced_on" date;--> statement-breakpoint
ALTER TABLE "inventory"."lots" ADD COLUMN "supplier_lot" text;--> statement-breakpoint
CREATE INDEX "lot_corrections_lot_idx" ON "inventory"."lot_corrections" ("tenant_id","lot_id");--> statement-breakpoint
CREATE INDEX "lots_supplier_lot_idx" ON "inventory"."lots" ("tenant_id","supplier_lot") WHERE "supplier_lot" is not null;--> statement-breakpoint
ALTER TABLE "inventory"."lot_corrections" ADD CONSTRAINT "lot_corrections_lot_fkey" FOREIGN KEY ("tenant_id","lot_id") REFERENCES "inventory"."lots"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "inventory"."lots" ADD CONSTRAINT "lots_dates_check" CHECK ("produced_on" <= "expiry_date");--> statement-breakpoint
ALTER TABLE "inventory"."lots" ADD CONSTRAINT "lots_supplier_lot_check" CHECK ("supplier_lot" = btrim("supplier_lot") and length("supplier_lot") between 1 and 64);--> statement-breakpoint
CREATE FUNCTION inventory.require_lot_correction()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, inventory
AS $$
BEGIN
  IF (NEW.tenant_id, NEW.item_id, NEW.code) IS DISTINCT FROM (OLD.tenant_id, OLD.item_id, OLD.code)
    OR NOT EXISTS (SELECT FROM inventory.lot_corrections correction
      WHERE correction.tenant_id = OLD.tenant_id AND correction.lot_id = OLD.id
        AND correction.created_at = now()
        AND (correction.expiry_date_before, correction.produced_on_before, correction.supplier_lot_before)
          IS NOT DISTINCT FROM (OLD.expiry_date, OLD.produced_on, OLD.supplier_lot)) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      CONSTRAINT = 'lots_correction_required',
      MESSAGE = 'the facts of a lot change only with a correction that keeps what they were';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER inventory_lots_correction_trigger
BEFORE UPDATE ON inventory.lots
FOR EACH ROW EXECUTE FUNCTION inventory.require_lot_correction();--> statement-breakpoint
CREATE FUNCTION inventory.protect_lot_corrections()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, inventory
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'lot_corrections_immutable',
    MESSAGE = 'corrections of a lot are only added';
END;
$$;--> statement-breakpoint
CREATE TRIGGER inventory_lot_corrections_immutable_trigger
BEFORE UPDATE OR DELETE ON inventory.lot_corrections
FOR EACH ROW EXECUTE FUNCTION inventory.protect_lot_corrections();--> statement-breakpoint
CREATE TRIGGER inventory_lot_corrections_no_truncate_trigger
BEFORE TRUNCATE ON inventory.lot_corrections
FOR EACH STATEMENT EXECUTE FUNCTION inventory.protect_lot_corrections();
