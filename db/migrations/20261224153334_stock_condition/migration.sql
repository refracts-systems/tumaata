-- owners: inventory
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0197 keeps how much of the stock on hand is in inspection or blocked; triggers let it change only with a recorded change or a movement in that condition, keep lots and serials equal to it, and refuse a promise of stock that may not be used

CREATE TYPE "inventory"."stock_condition" AS ENUM('available', 'inspection', 'blocked');--> statement-breakpoint
CREATE TABLE "inventory"."stock_condition_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" bigint NOT NULL,
	"from_condition" "inventory"."stock_condition" NOT NULL,
	"to_condition" "inventory"."stock_condition" NOT NULL,
	"identity" jsonb,
	"reason" text NOT NULL,
	"source_type" text,
	"source_id" uuid,
	"changed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_condition_changes_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "stock_condition_changes_conditions_check" CHECK ("from_condition" <> "to_condition"),
	CONSTRAINT "stock_condition_changes_identity_check" CHECK ("identity" is null or jsonb_typeof("identity") = 'object'),
	CONSTRAINT "stock_condition_changes_source_check" CHECK (("source_type" is null) = ("source_id" is null))
);
--> statement-breakpoint
ALTER TABLE "inventory"."lot_balances" ADD COLUMN "inspection" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory"."lot_balances" ADD COLUMN "blocked" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory"."movements" ADD COLUMN "condition" "inventory"."stock_condition" DEFAULT 'available'::"inventory"."stock_condition" NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory"."serial_units" ADD COLUMN "condition" "inventory"."stock_condition" DEFAULT 'available'::"inventory"."stock_condition" NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory"."stock_balances" ADD COLUMN "inspection" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory"."stock_balances" ADD COLUMN "blocked" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "stock_condition_changes_item_idx" ON "inventory"."stock_condition_changes" ("tenant_id","item_id","warehouse_id");--> statement-breakpoint
ALTER TABLE "inventory"."stock_condition_changes" ADD CONSTRAINT "stock_condition_changes_balance_fkey" FOREIGN KEY ("tenant_id","warehouse_id","item_id") REFERENCES "inventory"."stock_balances"("tenant_id","warehouse_id","item_id");--> statement-breakpoint
ALTER TABLE "inventory"."lot_balances" ADD CONSTRAINT "lot_balances_condition_check" CHECK ("inspection" >= 0 and "blocked" >= 0 and
      "inspection" + "blocked" <= "on_hand");--> statement-breakpoint
ALTER TABLE "inventory"."movements" ADD CONSTRAINT "movements_condition_check" CHECK ("condition" = 'available' or "kind" in ('receipt', 'issue'));--> statement-breakpoint
ALTER TABLE "inventory"."serial_units" ADD CONSTRAINT "serial_units_condition_check" CHECK ("condition" = 'available' or "status" = 'in_stock');--> statement-breakpoint
ALTER TABLE "inventory"."stock_balances" ADD CONSTRAINT "stock_balances_condition_check" CHECK ("inspection" >= 0 and "blocked" >= 0 and
      "inspection" + "blocked" <= "on_hand");--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.assert_condition_consistency()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, inventory
AS $$
DECLARE
  tenant uuid := NEW.tenant_id;
  item uuid;
  mode inventory.item_tracking;
  place uuid;
  places uuid[] := ARRAY[NEW.warehouse_id];
  held record;
  recorded record;
  named record;
BEGIN
  IF TG_TABLE_NAME = 'lot_balances' THEN
    SELECT lots.item_id INTO item FROM inventory.lots WHERE lots.tenant_id = tenant AND lots.id = NEW.lot_id;
  ELSE
    item := NEW.item_id;
  END IF;

  IF TG_TABLE_NAME = 'serial_units' AND TG_OP = 'UPDATE' THEN
    places := places || OLD.warehouse_id;
  END IF;

  SELECT items.tracking INTO mode FROM inventory.items WHERE items.tenant_id = tenant AND items.id = item;

  FOREACH place IN ARRAY places LOOP
    CONTINUE WHEN place IS NULL;

    SELECT COALESCE(sum(balance.inspection), 0) AS inspection, COALESCE(sum(balance.blocked), 0) AS blocked
    INTO held
    FROM inventory.stock_balances balance
    WHERE balance.tenant_id = tenant AND balance.warehouse_id = place AND balance.item_id = item;

    SELECT
      COALESCE(sum(fact.quantity) FILTER (WHERE fact.condition = 'inspection'), 0) AS inspection,
      COALESCE(sum(fact.quantity) FILTER (WHERE fact.condition = 'blocked'), 0) AS blocked
    INTO recorded
    FROM (
      SELECT change.to_condition AS condition, change.quantity
      FROM inventory.stock_condition_changes change
      WHERE change.tenant_id = tenant AND change.warehouse_id = place AND change.item_id = item
      UNION ALL
      SELECT change.from_condition, -change.quantity
      FROM inventory.stock_condition_changes change
      WHERE change.tenant_id = tenant AND change.warehouse_id = place AND change.item_id = item
      UNION ALL
      SELECT movement.condition, movement.quantity
      FROM inventory.movements movement
      WHERE movement.tenant_id = tenant AND movement.warehouse_id = place AND movement.item_id = item
        AND movement.condition <> 'available'
    ) fact;

    IF held IS DISTINCT FROM recorded THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        CONSTRAINT = 'stock_condition_consistency',
        MESSAGE = 'the condition of stock changes only with a recorded change or a movement';
    END IF;

    CONTINUE WHEN mode = 'none';

    IF mode = 'lot' THEN
      SELECT COALESCE(sum(balance.inspection), 0) AS inspection, COALESCE(sum(balance.blocked), 0) AS blocked
      INTO named
      FROM inventory.lot_balances balance
      JOIN inventory.lots ON lots.tenant_id = balance.tenant_id AND lots.id = balance.lot_id
      WHERE balance.tenant_id = tenant AND balance.warehouse_id = place AND lots.item_id = item;
    ELSE
      SELECT
        COALESCE(count(*) FILTER (WHERE unit.condition = 'inspection'), 0)::numeric AS inspection,
        COALESCE(count(*) FILTER (WHERE unit.condition = 'blocked'), 0)::numeric AS blocked
      INTO named
      FROM inventory.serial_units unit
      WHERE unit.tenant_id = tenant AND unit.warehouse_id = place AND unit.item_id = item
        AND unit.status = 'in_stock';
    END IF;

    IF held IS DISTINCT FROM named THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        CONSTRAINT = 'stock_condition_identity',
        MESSAGE = 'the lots or serials in a condition are not the stock in that condition';
    END IF;
  END LOOP;

  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER inventory_stock_balances_condition_insert_trigger
AFTER INSERT ON inventory.stock_balances
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW.inspection <> 0 OR NEW.blocked <> 0)
EXECUTE FUNCTION inventory.assert_condition_consistency();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER inventory_stock_balances_condition_update_trigger
AFTER UPDATE ON inventory.stock_balances
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW.inspection <> OLD.inspection OR NEW.blocked <> OLD.blocked)
EXECUTE FUNCTION inventory.assert_condition_consistency();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER inventory_lot_balances_condition_insert_trigger
AFTER INSERT ON inventory.lot_balances
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW.inspection <> 0 OR NEW.blocked <> 0)
EXECUTE FUNCTION inventory.assert_condition_consistency();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER inventory_lot_balances_condition_update_trigger
AFTER UPDATE ON inventory.lot_balances
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW.inspection <> OLD.inspection OR NEW.blocked <> OLD.blocked)
EXECUTE FUNCTION inventory.assert_condition_consistency();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER inventory_serial_units_condition_insert_trigger
AFTER INSERT ON inventory.serial_units
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW.condition <> 'available')
EXECUTE FUNCTION inventory.assert_condition_consistency();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER inventory_serial_units_condition_update_trigger
AFTER UPDATE ON inventory.serial_units
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW.condition <> 'available' OR OLD.condition <> 'available')
EXECUTE FUNCTION inventory.assert_condition_consistency();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER inventory_movements_condition_trigger
AFTER INSERT ON inventory.movements
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW.condition <> 'available')
EXECUTE FUNCTION inventory.assert_condition_consistency();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER inventory_stock_condition_changes_consistency_trigger
AFTER INSERT ON inventory.stock_condition_changes
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION inventory.assert_condition_consistency();--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.refuse_unusable_reservation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, inventory
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '23514',
    CONSTRAINT = 'stock_reservation_condition',
    MESSAGE = 'only available stock can be reserved';
END
$$;--> statement-breakpoint
CREATE TRIGGER inventory_stock_balances_reserve_available_trigger
BEFORE UPDATE OF reserved ON inventory.stock_balances
FOR EACH ROW
WHEN (NEW.reserved > OLD.reserved AND NEW.reserved > NEW.on_hand - NEW.inspection - NEW.blocked)
EXECUTE FUNCTION inventory.refuse_unusable_reservation();--> statement-breakpoint
CREATE TRIGGER inventory_lot_balances_reserve_available_trigger
BEFORE UPDATE OF reserved ON inventory.lot_balances
FOR EACH ROW
WHEN (NEW.reserved > OLD.reserved AND NEW.reserved > NEW.on_hand - NEW.inspection - NEW.blocked)
EXECUTE FUNCTION inventory.refuse_unusable_reservation();--> statement-breakpoint
CREATE TRIGGER inventory_serial_units_reserve_available_trigger
BEFORE UPDATE OF reservation_id ON inventory.serial_units
FOR EACH ROW
WHEN (NEW.reservation_id IS NOT NULL AND NEW.reservation_id IS DISTINCT FROM OLD.reservation_id AND NEW.condition <> 'available')
EXECUTE FUNCTION inventory.refuse_unusable_reservation();--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.keep_stock_condition_changes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, inventory
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '23514',
    CONSTRAINT = 'stock_condition_changes_immutable',
    MESSAGE = 'a change of condition is never edited or deleted';
END
$$;--> statement-breakpoint
CREATE TRIGGER inventory_stock_condition_changes_immutable_trigger
BEFORE UPDATE OR DELETE ON inventory.stock_condition_changes
FOR EACH ROW EXECUTE FUNCTION inventory.keep_stock_condition_changes();--> statement-breakpoint
CREATE TRIGGER inventory_stock_condition_changes_no_truncate_trigger
BEFORE TRUNCATE ON inventory.stock_condition_changes
FOR EACH STATEMENT EXECUTE FUNCTION inventory.keep_stock_condition_changes();
