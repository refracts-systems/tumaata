-- owners: inventory
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0196 lets a document name the lots or serials of stock on hand; a trigger lets the tracking of a used item change only with it, a closed stock day refuses it, and it is never edited

CREATE TABLE "inventory"."identity_assignment_lines" (
	"tenant_id" uuid,
	"assignment_id" uuid,
	"position" integer,
	"warehouse_id" uuid NOT NULL,
	"quantity" bigint NOT NULL,
	"identity" jsonb NOT NULL,
	CONSTRAINT "identity_assignment_lines_pkey" PRIMARY KEY("tenant_id","assignment_id","position"),
	CONSTRAINT "identity_assignment_lines_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "identity_assignment_lines_identity_check" CHECK (jsonb_typeof("identity") = 'object')
);
--> statement-breakpoint
CREATE TABLE "inventory"."identity_assignments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"tracking" "inventory"."item_tracking" NOT NULL,
	"reason" text NOT NULL,
	"counted_by" text NOT NULL,
	"posted_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_assignments_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "identity_assignments_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "identity_assignments_tracking_check" CHECK ("tracking" <> 'none')
);
--> statement-breakpoint
ALTER TABLE "inventory"."identity_assignment_lines" ADD CONSTRAINT "identity_assignment_lines_assignment_fkey" FOREIGN KEY ("tenant_id","assignment_id") REFERENCES "inventory"."identity_assignments"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "inventory"."identity_assignment_lines" ADD CONSTRAINT "identity_assignment_lines_warehouse_fkey" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "inventory"."warehouses"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "inventory"."identity_assignments" ADD CONSTRAINT "identity_assignments_item_fkey" FOREIGN KEY ("tenant_id","item_id") REFERENCES "inventory"."items"("tenant_id","id");--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.guard_item_tracking() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, inventory AS $$ BEGIN IF NEW.tracking = OLD.tracking OR (NOT EXISTS (SELECT 1 FROM inventory.movements WHERE tenant_id = NEW.tenant_id AND item_id = NEW.id) AND NOT EXISTS (SELECT 1 FROM inventory.stock_balances WHERE tenant_id = NEW.tenant_id AND item_id = NEW.id AND on_hand > 0)) THEN RETURN NEW; END IF; IF OLD.tracking <> 'none' OR NOT EXISTS (SELECT 1 FROM inventory.identity_assignments WHERE tenant_id = NEW.tenant_id AND item_id = NEW.id AND tracking = NEW.tracking) THEN RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'item_tracking_locked', MESSAGE = 'a used item changes its tracking only with an identity assignment'; END IF; RETURN NEW; END $$;--> statement-breakpoint
CREATE TRIGGER inventory_guard_item_tracking_trigger BEFORE UPDATE OF tracking ON inventory.items FOR EACH ROW EXECUTE FUNCTION inventory.guard_item_tracking();--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.refuse_assignment_on_closed_day() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, inventory AS $$ DECLARE entity uuid; until timestamptz; BEGIN SELECT legal_entity_id INTO entity FROM inventory.warehouses WHERE tenant_id = NEW.tenant_id AND id = NEW.warehouse_id; PERFORM pg_advisory_xact_lock_shared(hashtextextended('inventory.stock_day:' || NEW.tenant_id || ':' || entity, 0)); SELECT closed_until INTO until FROM inventory.stock_day_changes WHERE tenant_id = NEW.tenant_id AND legal_entity_id = entity ORDER BY number DESC LIMIT 1; IF until IS NOT NULL AND clock_timestamp() < until THEN RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'stock_day_closed', MESSAGE = 'the stock day is closed'; END IF; RETURN NEW; END $$;--> statement-breakpoint
CREATE TRIGGER inventory_assignment_closed_day_trigger BEFORE INSERT ON inventory.identity_assignment_lines FOR EACH ROW EXECUTE FUNCTION inventory.refuse_assignment_on_closed_day();--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.keep_identity_assignments() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, inventory AS $$ BEGIN RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'identity_assignments_immutable', MESSAGE = 'an identity assignment is never edited or deleted'; END $$;--> statement-breakpoint
CREATE TRIGGER inventory_identity_assignments_immutable_trigger BEFORE UPDATE OR DELETE ON inventory.identity_assignments FOR EACH ROW EXECUTE FUNCTION inventory.keep_identity_assignments();--> statement-breakpoint
CREATE TRIGGER inventory_identity_assignments_no_truncate_trigger BEFORE TRUNCATE ON inventory.identity_assignments FOR EACH STATEMENT EXECUTE FUNCTION inventory.keep_identity_assignments();--> statement-breakpoint
CREATE TRIGGER inventory_identity_assignment_lines_immutable_trigger BEFORE UPDATE OR DELETE ON inventory.identity_assignment_lines FOR EACH ROW EXECUTE FUNCTION inventory.keep_identity_assignments();--> statement-breakpoint
CREATE TRIGGER inventory_identity_assignment_lines_no_truncate_trigger BEFORE TRUNCATE ON inventory.identity_assignment_lines FOR EACH STATEMENT EXECUTE FUNCTION inventory.keep_identity_assignments();
