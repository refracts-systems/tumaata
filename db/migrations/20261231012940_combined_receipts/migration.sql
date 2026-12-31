-- owner: procurement
-- reviewed: 2026-12-31
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a receipt can cover several purchase orders, which its lines name (ADR-0281). Its own order becomes optional: it
-- stays filled for a receipt of one order, so a version of the application that still reads it goes on working.
ALTER TABLE "procurement"."purchase_receipt_lines" DROP CONSTRAINT "purchase_receipt_lines_tenant_receipt_order_fkey";--> statement-breakpoint
ALTER TABLE "procurement"."purchase_receipts" DROP CONSTRAINT "purchase_receipts_tenant_id_id_order_key";--> statement-breakpoint
ALTER TABLE "procurement"."purchase_receipts" ALTER COLUMN "purchase_order_id" DROP NOT NULL;--> statement-breakpoint
-- The foreign key that is gone also kept the lines of a receipt on its order. This keeps what is still true: a receipt that names
-- an order has lines of that order only, and the orders of any other receipt belong to one supplier account (PRC-VRCPT-2).
CREATE FUNCTION procurement.assert_purchase_receipt_orders()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, procurement
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM procurement.purchase_receipts AS receipt
    WHERE receipt.tenant_id = NEW.tenant_id
      AND receipt.id = NEW.receipt_id
      AND receipt.purchase_order_id <> NEW.purchase_order_id
  ) OR EXISTS (
    SELECT 1
    FROM procurement.purchase_receipt_lines AS other
    JOIN procurement.purchase_orders AS others
      ON others.tenant_id = other.tenant_id AND others.id = other.purchase_order_id
    JOIN procurement.purchase_orders AS own
      ON own.tenant_id = NEW.tenant_id AND own.id = NEW.purchase_order_id
    WHERE other.tenant_id = NEW.tenant_id
      AND other.receipt_id = NEW.receipt_id
      AND others.supplier_account_id <> own.supplier_account_id
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'purchase_receipt_lines_receipt_orders_check',
      MESSAGE = 'the orders of a receipt belong to one supplier account';
  END IF;

  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER purchase_receipt_line_orders_trigger
AFTER INSERT ON procurement.purchase_receipt_lines
FOR EACH ROW EXECUTE FUNCTION procurement.assert_purchase_receipt_orders();
--> statement-breakpoint
-- Both guards of the 2026-08-25 migration read the order of the header. The lines now say it as well.
CREATE TRIGGER purchase_receipt_line_order_state_trigger
BEFORE INSERT ON procurement.purchase_receipt_lines
FOR EACH ROW EXECUTE FUNCTION procurement.assert_purchase_receipt_order_confirmed();--> statement-breakpoint
CREATE OR REPLACE FUNCTION procurement.protect_purchase_order_receipts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, procurement
AS $$
BEGIN
  IF NEW.status::text = 'cancelled'
    AND OLD.status::text IS DISTINCT FROM NEW.status::text
    AND (
      EXISTS (
        SELECT 1
        FROM procurement.purchase_receipts
        WHERE tenant_id = OLD.tenant_id
          AND purchase_order_id = OLD.id
      ) OR EXISTS (
        SELECT 1
        FROM procurement.purchase_receipt_lines
        WHERE tenant_id = OLD.tenant_id
          AND purchase_order_id = OLD.id
      )
    ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'purchase_order_receipt_state_check',
      MESSAGE = 'purchase orders with receipts cannot be cancelled';
  END IF;

  RETURN NEW;
END;
$$;
