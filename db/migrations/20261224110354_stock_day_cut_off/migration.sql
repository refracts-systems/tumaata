-- owners: inventory, party
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0192 gives a legal entity its own time zone and lets it close its stock days; a trigger refuses every receipt and issue of a closed day and the changes are kept

CREATE TABLE "inventory"."stock_day_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"action" text NOT NULL,
	"day" date NOT NULL,
	"closed_through" date NOT NULL,
	"closed_until" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"reason" text,
	"acted_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_day_changes_number_key" UNIQUE("tenant_id","legal_entity_id","number"),
	CONSTRAINT "stock_day_changes_action_check" CHECK (("action" = 'closed' and "closed_through" = "day") or
      ("action" = 'reopened' and "closed_through" = "day" - 1 and "reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "party"."legal_entities" ADD COLUMN "time_zone" text;--> statement-breakpoint
ALTER TABLE "inventory"."stock_day_changes" ADD CONSTRAINT "stock_day_changes_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.refuse_closed_stock_day() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, inventory AS $$ DECLARE entity uuid; through date; until timestamptz; stock_day text := nullif(current_setting('tumaata.stock_date', true), ''); BEGIN IF NEW.kind NOT IN ('receipt', 'issue') THEN RETURN NEW; END IF; SELECT legal_entity_id INTO entity FROM inventory.warehouses WHERE tenant_id = NEW.tenant_id AND id = NEW.warehouse_id; IF entity IS NULL THEN RETURN NEW; END IF; PERFORM pg_advisory_xact_lock_shared(hashtextextended('inventory.stock_day:' || NEW.tenant_id || ':' || entity, 0)); SELECT closed_through, closed_until INTO through, until FROM inventory.stock_day_changes WHERE tenant_id = NEW.tenant_id AND legal_entity_id = entity ORDER BY number DESC LIMIT 1; IF through IS NOT NULL AND ((stock_day IS NULL AND clock_timestamp() < until) OR stock_day::date <= through) THEN RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'stock_day_closed', MESSAGE = 'the stock day is closed'; END IF; RETURN NEW; END $$;--> statement-breakpoint
CREATE TRIGGER inventory_refuse_closed_stock_day_trigger BEFORE INSERT ON inventory.movements FOR EACH ROW EXECUTE FUNCTION inventory.refuse_closed_stock_day();--> statement-breakpoint
CREATE OR REPLACE FUNCTION inventory.keep_stock_day_changes() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, inventory AS $$ BEGIN RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'stock_day_changes_immutable', MESSAGE = 'a stock day change is never edited or deleted'; END $$;--> statement-breakpoint
CREATE TRIGGER inventory_stock_day_changes_immutable_trigger BEFORE UPDATE OR DELETE ON inventory.stock_day_changes FOR EACH ROW EXECUTE FUNCTION inventory.keep_stock_day_changes();
--> statement-breakpoint
CREATE TRIGGER inventory_stock_day_changes_no_truncate_trigger BEFORE TRUNCATE ON inventory.stock_day_changes FOR EACH STATEMENT EXECUTE FUNCTION inventory.keep_stock_day_changes();
