-- owners: inventory
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0226: a lot keeps the last day it may leave without being tested again, and a change of it names the document that tested the lot

ALTER TABLE "inventory"."lot_corrections" ADD COLUMN "retest_on_before" date;--> statement-breakpoint
ALTER TABLE "inventory"."lot_corrections" ADD COLUMN "source_type" text;--> statement-breakpoint
ALTER TABLE "inventory"."lot_corrections" ADD COLUMN "source_id" uuid;--> statement-breakpoint
ALTER TABLE "inventory"."lots" ADD COLUMN "retest_on" date;--> statement-breakpoint
ALTER TABLE "inventory"."lot_corrections" ADD CONSTRAINT "lot_corrections_source_check" CHECK (("source_type" is null) = ("source_id" is null));--> statement-breakpoint
ALTER TABLE "inventory"."lots" ADD CONSTRAINT "lots_retest_check" CHECK ("produced_on" <= "retest_on" and "retest_on" <= "expiry_date");--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.require_lot_correction()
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
        AND (correction.expiry_date_before, correction.produced_on_before, correction.retest_on_before,
          correction.supplier_lot_before)
          IS NOT DISTINCT FROM (OLD.expiry_date, OLD.produced_on, OLD.retest_on, OLD.supplier_lot)) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      CONSTRAINT = 'lots_correction_required',
      MESSAGE = 'the facts of a lot change only with a correction that keeps what they were';
  END IF;

  RETURN NEW;
END;
$$;
