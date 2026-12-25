-- owners: sales, procurement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0222 lets go of the rest of an order line, and an order with deliveries is not cancelled

CREATE TABLE "sales"."order_line_closings" (
	"tenant_id" uuid,
	"order_line_id" uuid,
	"quantity" bigint NOT NULL,
	"reason" text NOT NULL,
	"closed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_line_closings_pkey" PRIMARY KEY("tenant_id","order_line_id"),
	CONSTRAINT "order_line_closings_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "order_line_closings_reason_check" CHECK ("reason" ~ '[^[:space:]]')
);
--> statement-breakpoint
CREATE TABLE "procurement"."purchase_order_line_closings" (
	"tenant_id" uuid,
	"purchase_order_id" uuid NOT NULL,
	"purchase_order_line_id" uuid,
	"quantity" bigint NOT NULL,
	"reason" text NOT NULL,
	"closed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_order_line_closings_pkey" PRIMARY KEY("tenant_id","purchase_order_line_id"),
	CONSTRAINT "purchase_order_line_closings_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "purchase_order_line_closings_reason_check" CHECK ("reason" ~ '[^[:space:]]')
);
--> statement-breakpoint
ALTER TABLE "sales"."order_line_closings" ADD CONSTRAINT "order_line_closings_line_fkey" FOREIGN KEY ("tenant_id","order_line_id") REFERENCES "sales"."order_lines"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_line_closings" ADD CONSTRAINT "purchase_order_line_closings_line_fkey" FOREIGN KEY ("tenant_id","purchase_order_id","purchase_order_line_id") REFERENCES "procurement"."purchase_order_lines"("tenant_id","purchase_order_id","id");--> statement-breakpoint
CREATE FUNCTION sales.protect_order_line_closings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, sales
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'order_line_closings_immutable',
    MESSAGE = 'the closing of an order line is not changed';
END;
$$;--> statement-breakpoint
CREATE TRIGGER sales_order_line_closings_immutable_trigger
BEFORE UPDATE OR DELETE ON sales.order_line_closings
FOR EACH ROW EXECUTE FUNCTION sales.protect_order_line_closings();--> statement-breakpoint
CREATE TRIGGER sales_order_line_closings_no_truncate_trigger
BEFORE TRUNCATE ON sales.order_line_closings
FOR EACH STATEMENT EXECUTE FUNCTION sales.protect_order_line_closings();--> statement-breakpoint
CREATE FUNCTION procurement.protect_purchase_order_line_closings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, procurement
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'purchase_order_line_closings_immutable',
    MESSAGE = 'the closing of a purchase order line is not changed';
END;
$$;--> statement-breakpoint
CREATE TRIGGER procurement_purchase_order_line_closings_immutable_trigger
BEFORE UPDATE OR DELETE ON procurement.purchase_order_line_closings
FOR EACH ROW EXECUTE FUNCTION procurement.protect_purchase_order_line_closings();--> statement-breakpoint
CREATE TRIGGER procurement_purchase_order_line_closings_no_truncate_trigger
BEFORE TRUNCATE ON procurement.purchase_order_line_closings
FOR EACH STATEMENT EXECUTE FUNCTION procurement.protect_purchase_order_line_closings();--> statement-breakpoint
CREATE FUNCTION sales.require_order_without_deliveries()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, sales
AS $$
BEGIN
  IF EXISTS (SELECT FROM sales.deliveries delivery
    WHERE delivery.tenant_id = NEW.tenant_id AND delivery.order_id = NEW.id) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      CONSTRAINT = 'orders_cancelled_without_deliveries',
      MESSAGE = 'an order with deliveries is not cancelled; its rest is closed';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER sales_orders_cancelled_without_deliveries_trigger
BEFORE UPDATE OF status ON sales.orders
FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status <> 'cancelled')
EXECUTE FUNCTION sales.require_order_without_deliveries();--> statement-breakpoint
-- The 2026-08-25 function, which now leaves out what nobody waits for any more.
CREATE OR REPLACE FUNCTION procurement.assert_purchase_receipt_quantity(
  target_tenant_id uuid,
  target_order_line_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, procurement
AS $$
DECLARE
  expected_quantity numeric;
  received_quantity numeric;
BEGIN
  SELECT quantity::numeric
  INTO expected_quantity
  FROM procurement.purchase_order_lines
  WHERE tenant_id = target_tenant_id
    AND id = target_order_line_id
  FOR UPDATE;

  IF expected_quantity IS NULL THEN
    RETURN;
  END IF;

  SELECT expected_quantity - coalesce(sum(quantity::numeric), 0)
  INTO expected_quantity
  FROM procurement.purchase_order_line_closings
  WHERE tenant_id = target_tenant_id
    AND purchase_order_line_id = target_order_line_id;

  SELECT coalesce(sum(quantity::numeric), 0)
  INTO received_quantity
  FROM procurement.purchase_receipt_lines
  WHERE tenant_id = target_tenant_id
    AND purchase_order_line_id = target_order_line_id;

  IF received_quantity > expected_quantity THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'purchase_receipt_lines_ordered_quantity_check',
      MESSAGE = 'received quantity cannot exceed ordered quantity';
  END IF;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER purchase_order_line_closing_quantity_trigger
AFTER INSERT ON procurement.purchase_order_line_closings
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION procurement.assert_purchase_receipt_quantities();
