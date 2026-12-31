-- owner: sales
-- reviewed: 2026-12-31
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a delivery can cover several orders, which its lines name (ADR-0281). Its own order and that of its proof become
-- optional: they stay filled for one order, so a version of the application that still reads them goes on working.
ALTER TABLE "sales"."deliveries" ALTER COLUMN "order_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sales"."delivery_proofs" ALTER COLUMN "order_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "deliveries_tenant_order_idx" ON "sales"."deliveries" ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "delivery_lines_order_idx" ON "sales"."delivery_lines" ("tenant_id","order_id","delivery_id");--> statement-breakpoint
ALTER TABLE "sales"."customer_returns" DROP CONSTRAINT "customer_returns_delivery_fkey", ADD CONSTRAINT "customer_returns_delivery_fkey" FOREIGN KEY ("tenant_id","delivery_id") REFERENCES "sales"."deliveries"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "sales"."delivery_lines" DROP CONSTRAINT "delivery_lines_delivery_fkey", ADD CONSTRAINT "delivery_lines_delivery_fkey" FOREIGN KEY ("tenant_id","delivery_id") REFERENCES "sales"."deliveries"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "sales"."delivery_proofs" DROP CONSTRAINT "delivery_proofs_delivery_fkey", ADD CONSTRAINT "delivery_proofs_delivery_fkey" FOREIGN KEY ("tenant_id","delivery_id") REFERENCES "sales"."deliveries"("tenant_id","id");--> statement-breakpoint
-- After the foreign keys that used it; drizzle-kit puts it first.
ALTER TABLE "sales"."deliveries" DROP CONSTRAINT "deliveries_tenant_order_id_key";--> statement-breakpoint
-- The foreign keys that are gone also kept the lines of a delivery on its order. This keeps what is still true: a delivery that
-- names an order has lines of that order only, and the orders of any other delivery are of one customer (SAL-DLV-3).
CREATE FUNCTION sales.assert_delivery_orders()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, sales
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM sales.deliveries AS delivery
    WHERE delivery.tenant_id = NEW.tenant_id
      AND delivery.id = NEW.delivery_id
      AND delivery.order_id <> NEW.order_id
  ) OR EXISTS (
    SELECT 1
    FROM sales.delivery_lines AS other
    JOIN sales.orders AS others
      ON others.tenant_id = other.tenant_id AND others.id = other.order_id
    JOIN sales.orders AS own
      ON own.tenant_id = NEW.tenant_id AND own.id = NEW.order_id
    WHERE other.tenant_id = NEW.tenant_id
      AND other.delivery_id = NEW.delivery_id
      AND others.customer_id <> own.customer_id
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'delivery_lines_delivery_orders_check',
      MESSAGE = 'the orders of a delivery are of one customer';
  END IF;

  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER sales_delivery_line_orders_trigger
AFTER INSERT ON sales.delivery_lines
FOR EACH ROW EXECUTE FUNCTION sales.assert_delivery_orders();--> statement-breakpoint
-- A return stays with one order, which its foreign key on the delivery said before.
CREATE FUNCTION sales.assert_return_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, sales
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM sales.customer_returns AS own
    JOIN sales.delivery_lines AS delivered
      ON delivered.tenant_id = own.tenant_id
      AND delivered.delivery_id = own.delivery_id
      AND delivered.order_id = own.order_id
    WHERE own.tenant_id = NEW.tenant_id
      AND own.id = NEW.return_id
      AND delivered.order_line_id = NEW.order_line_id
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'customer_return_lines_order_check',
      MESSAGE = 'the lines of a return are of its order';
  END IF;

  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER sales_customer_return_line_order_trigger
AFTER INSERT ON sales.customer_return_lines
FOR EACH ROW EXECUTE FUNCTION sales.assert_return_order();--> statement-breakpoint
-- The 2026-12-24 function read the order of the header. The lines say it for every delivery.
CREATE OR REPLACE FUNCTION sales.require_order_without_deliveries()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, sales
AS $$
BEGIN
  IF EXISTS (SELECT FROM sales.delivery_lines line
    WHERE line.tenant_id = NEW.tenant_id AND line.order_id = NEW.id) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      CONSTRAINT = 'orders_cancelled_without_deliveries',
      MESSAGE = 'an order with deliveries is not cancelled; its rest is closed';
  END IF;

  RETURN NEW;
END;
$$;
