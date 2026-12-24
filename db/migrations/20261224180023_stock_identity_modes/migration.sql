-- owners: inventory
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0196 lets the same document change lots to serials or back, or end tracking; the trigger accepts only the change that the latest assignment of the item records

ALTER TYPE "inventory"."serial_status" ADD VALUE 'renamed';--> statement-breakpoint
ALTER TABLE "inventory"."identity_assignment_lines" ADD COLUMN "replaces" jsonb;--> statement-breakpoint
ALTER TABLE "inventory"."identity_assignments" ADD COLUMN "from_tracking" "inventory"."item_tracking" DEFAULT 'none'::"inventory"."item_tracking" NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory"."identity_assignment_lines" ALTER COLUMN "identity" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory"."identity_assignment_lines" DROP CONSTRAINT "identity_assignment_lines_identity_check", ADD CONSTRAINT "identity_assignment_lines_identity_check" CHECK (("identity" is not null or "replaces" is not null) and
      jsonb_typeof("identity") = 'object' and jsonb_typeof("replaces") = 'object');--> statement-breakpoint
ALTER TABLE "inventory"."identity_assignments" DROP CONSTRAINT "identity_assignments_tracking_check", ADD CONSTRAINT "identity_assignments_tracking_check" CHECK ("tracking" <> "from_tracking");--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.guard_item_tracking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, inventory
AS $$
DECLARE
  latest record;
BEGIN
  IF NEW.tracking = OLD.tracking
    OR (
      NOT EXISTS (
        SELECT 1 FROM inventory.movements
        WHERE tenant_id = NEW.tenant_id AND item_id = NEW.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM inventory.stock_balances
        WHERE tenant_id = NEW.tenant_id AND item_id = NEW.id AND on_hand > 0
      )
    )
  THEN
    RETURN NEW;
  END IF;

  SELECT assignment.from_tracking, assignment.tracking INTO latest
  FROM inventory.identity_assignments assignment
  WHERE assignment.tenant_id = NEW.tenant_id AND assignment.item_id = NEW.id
  ORDER BY assignment.number DESC
  LIMIT 1;

  IF NOT FOUND OR latest.from_tracking <> OLD.tracking OR latest.tracking <> NEW.tracking THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'item_tracking_locked',
      MESSAGE = 'a used item changes its tracking only with an identity assignment';
  END IF;

  RETURN NEW;
END
$$;
