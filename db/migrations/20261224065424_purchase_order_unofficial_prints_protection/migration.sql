-- owner: procurement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: ADR-0188. The record of who made an unofficial copy is evidence, so it is append-only.

CREATE FUNCTION procurement.protect_unofficial_print()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'purchase_order_unofficial_prints_append_only',
    MESSAGE = 'the record of an unofficial copy cannot change';
END;
$$;--> statement-breakpoint
CREATE TRIGGER purchase_order_unofficial_prints_mutation_trigger
BEFORE UPDATE OR DELETE ON procurement.purchase_order_unofficial_prints
FOR EACH ROW EXECUTE FUNCTION procurement.protect_unofficial_print();--> statement-breakpoint
CREATE TRIGGER purchase_order_unofficial_prints_no_truncate_trigger
BEFORE TRUNCATE ON procurement.purchase_order_unofficial_prints
FOR EACH STATEMENT EXECUTE FUNCTION procurement.refuse_truncate();
