-- owner: billing
-- reviewed: 2026-12-30
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: a trigger keeps these rows from being changed or deleted, and TRUNCATE does not run it, so each table
--   refuses that too, as the older protected tables do.

CREATE FUNCTION billing.refuse_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = TG_TABLE_NAME || '_no_truncate',
    MESSAGE = format('%I.%I holds protected facts and cannot be truncated', TG_TABLE_SCHEMA, TG_TABLE_NAME);
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bill_exceptions_no_truncate_trigger
BEFORE TRUNCATE ON billing.bill_exceptions
FOR EACH STATEMENT EXECUTE FUNCTION billing.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER bill_holds_no_truncate_trigger
BEFORE TRUNCATE ON billing.bill_holds
FOR EACH STATEMENT EXECUTE FUNCTION billing.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER bill_lookalike_rules_no_truncate_trigger
BEFORE TRUNCATE ON billing.bill_lookalike_rules
FOR EACH STATEMENT EXECUTE FUNCTION billing.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER bill_lookalikes_no_truncate_trigger
BEFORE TRUNCATE ON billing.bill_lookalikes
FOR EACH STATEMENT EXECUTE FUNCTION billing.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER missing_goods_clearing_bills_no_truncate_trigger
BEFORE TRUNCATE ON billing.missing_goods_clearing_bills
FOR EACH STATEMENT EXECUTE FUNCTION billing.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER missing_goods_clearing_lines_no_truncate_trigger
BEFORE TRUNCATE ON billing.missing_goods_clearing_lines
FOR EACH STATEMENT EXECUTE FUNCTION billing.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER missing_goods_clearings_no_truncate_trigger
BEFORE TRUNCATE ON billing.missing_goods_clearings
FOR EACH STATEMENT EXECUTE FUNCTION billing.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER missing_goods_undoing_bills_no_truncate_trigger
BEFORE TRUNCATE ON billing.missing_goods_undoing_bills
FOR EACH STATEMENT EXECUTE FUNCTION billing.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER missing_goods_undoings_no_truncate_trigger
BEFORE TRUNCATE ON billing.missing_goods_undoings
FOR EACH STATEMENT EXECUTE FUNCTION billing.refuse_truncate();
