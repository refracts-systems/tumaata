-- owner: procurement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: the trigger on purchase order lines shared the function of receipt lines, which reads
--   purchase_order_line_id. An order line has no such column, so every change of a
--   draft line failed at commit. Its own function checks the line itself; the rule stays the same.

CREATE FUNCTION procurement.assert_purchase_order_line_receipts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, procurement
AS $$
BEGIN
  PERFORM procurement.assert_purchase_receipt_quantity(NEW.tenant_id, NEW.id);

  RETURN NULL;
END;
$$;
--> statement-breakpoint

DROP TRIGGER purchase_order_line_receipt_quantity_trigger ON procurement.purchase_order_lines;
--> statement-breakpoint

-- A line with receipts cannot be deleted: purchase_receipt_lines refers to it, and lines of a
-- confirmed order are immutable already.
CREATE CONSTRAINT TRIGGER purchase_order_line_receipt_quantity_trigger
AFTER UPDATE ON procurement.purchase_order_lines
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION procurement.assert_purchase_order_line_receipts();
