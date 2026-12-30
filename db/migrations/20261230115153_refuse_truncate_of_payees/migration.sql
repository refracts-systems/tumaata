-- owner: settlement
-- reviewed: 2026-12-30
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: a trigger keeps these rows from being changed or deleted, and TRUNCATE does not run it, so each table
--   refuses that too, as the older protected tables do.

CREATE FUNCTION settlement.refuse_truncate()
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
CREATE TRIGGER payment_payees_no_truncate_trigger
BEFORE TRUNCATE ON settlement.payment_payees
FOR EACH STATEMENT EXECUTE FUNCTION settlement.refuse_truncate();
