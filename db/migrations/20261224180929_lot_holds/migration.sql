-- owners: inventory
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: A held lot stays held for what arrives later, unusable stock can be transferred, and a tenant keeps its own reasons (ADR-0197).

CREATE TABLE "inventory"."lot_holds" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"condition" "inventory"."stock_condition" NOT NULL,
	"reason" text NOT NULL,
	"reason_code" text,
	"held_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	"end_reason" text,
	"end_reason_code" text,
	CONSTRAINT "lot_holds_condition_check" CHECK ("condition" <> 'available'),
	CONSTRAINT "lot_holds_end_check" CHECK (("ended_at" is null) = ("ended_by" is null) and
      ("ended_at" is null) = ("end_reason" is null) and
      ("end_reason_code" is null or "ended_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "inventory"."stock_condition_reasons" (
	"tenant_id" uuid,
	"code" text,
	"label" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_condition_reasons_pkey" PRIMARY KEY("tenant_id","code"),
	CONSTRAINT "stock_condition_reasons_code_check" CHECK ("code" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "stock_condition_reasons_label_check" CHECK ("label" = btrim("label") and length("label") between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "inventory"."stock_condition_changes" ADD COLUMN "reason_code" text;--> statement-breakpoint
ALTER TABLE "inventory"."stock_transfer_lines" ADD COLUMN "condition" "inventory"."stock_condition" DEFAULT 'available'::"inventory"."stock_condition" NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "lot_holds_open_key" ON "inventory"."lot_holds" ("tenant_id","lot_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "lot_holds_lot_idx" ON "inventory"."lot_holds" ("tenant_id","lot_id");--> statement-breakpoint
ALTER TABLE "inventory"."lot_holds" ADD CONSTRAINT "lot_holds_lot_fkey" FOREIGN KEY ("tenant_id","lot_id") REFERENCES "inventory"."lots"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "inventory"."lot_holds" ADD CONSTRAINT "lot_holds_reason_fkey" FOREIGN KEY ("tenant_id","reason_code") REFERENCES "inventory"."stock_condition_reasons"("tenant_id","code");--> statement-breakpoint
ALTER TABLE "inventory"."lot_holds" ADD CONSTRAINT "lot_holds_end_reason_fkey" FOREIGN KEY ("tenant_id","end_reason_code") REFERENCES "inventory"."stock_condition_reasons"("tenant_id","code");--> statement-breakpoint
ALTER TABLE "inventory"."stock_condition_changes" ADD CONSTRAINT "stock_condition_changes_reason_fkey" FOREIGN KEY ("tenant_id","reason_code") REFERENCES "inventory"."stock_condition_reasons"("tenant_id","code");--> statement-breakpoint
ALTER TABLE "inventory"."stock_condition_reasons" ADD CONSTRAINT "stock_condition_reasons_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id");--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.assert_lot_held()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, inventory
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM inventory.lot_holds hold
    JOIN inventory.lot_balances balance
      ON balance.tenant_id = hold.tenant_id AND balance.lot_id = hold.lot_id
    WHERE hold.tenant_id = NEW.tenant_id AND hold.lot_id = NEW.lot_id AND hold.ended_at IS NULL
      AND balance.on_hand > balance.inspection + balance.blocked
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'lot_holds_none_available',
      MESSAGE = 'a lot that is on hold has no available stock';
  END IF;

  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER inventory_lot_balances_held_insert_trigger
AFTER INSERT ON inventory.lot_balances
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW.on_hand > NEW.inspection + NEW.blocked)
EXECUTE FUNCTION inventory.assert_lot_held();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER inventory_lot_balances_held_update_trigger
AFTER UPDATE ON inventory.lot_balances
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW.on_hand - NEW.inspection - NEW.blocked > OLD.on_hand - OLD.inspection - OLD.blocked)
EXECUTE FUNCTION inventory.assert_lot_held();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER inventory_lot_holds_held_trigger
AFTER INSERT ON inventory.lot_holds
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION inventory.assert_lot_held();--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.keep_lot_holds()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, inventory
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL
      AND to_jsonb(NEW) - ARRAY['ended_at', 'ended_by', 'end_reason', 'end_reason_code']
        = to_jsonb(OLD) - ARRAY['ended_at', 'ended_by', 'end_reason', 'end_reason_code'] THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = '23514',
    CONSTRAINT = 'lot_holds_immutable',
    MESSAGE = 'a hold is ended once and never edited or deleted';
END
$$;--> statement-breakpoint
CREATE TRIGGER inventory_lot_holds_immutable_trigger
BEFORE UPDATE OR DELETE ON inventory.lot_holds
FOR EACH ROW EXECUTE FUNCTION inventory.keep_lot_holds();--> statement-breakpoint
CREATE TRIGGER inventory_lot_holds_no_truncate_trigger
BEFORE TRUNCATE ON inventory.lot_holds
FOR EACH STATEMENT EXECUTE FUNCTION inventory.keep_lot_holds();
