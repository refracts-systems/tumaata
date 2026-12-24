-- owner: sales
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: ADR-0187 decision 7. A draft quotation or order keeps the legal entity of its customer from the
--   start, so existing drafts take it; confirmed and cancelled orders are left as they are. The legal
--   entity no longer changes after confirmation; the function is the 2026-11-25 number protection with
--   that column added.

CREATE OR REPLACE FUNCTION sales.reject_terminal_order_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, sales
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
    AND OLD.status::text IS DISTINCT FROM NEW.status::text
    AND NOT (
      (OLD.status::text = 'draft' AND NEW.status::text = 'confirmed') OR
      (OLD.status::text = 'confirmed' AND NEW.status::text = 'cancelled')
    ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'sales_order_state_transition_check',
      MESSAGE = 'invalid sales order state transition';
  END IF;

  IF TG_OP = 'DELETE' AND OLD.status::text IN ('confirmed', 'cancelled') THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'sales_terminal_order_immutable',
      MESSAGE = 'terminal sales orders are immutable';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status::text = 'cancelled' THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        CONSTRAINT = 'sales_terminal_order_immutable',
        MESSAGE = 'terminal sales orders are immutable';
    END IF;

    IF OLD.status::text = 'confirmed' THEN
      IF NEW.status::text <> 'cancelled' OR
        NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR
        NEW.customer_id IS DISTINCT FROM OLD.customer_id OR
        NEW.quotation_id IS DISTINCT FROM OLD.quotation_id OR
        NEW.confirmation_idempotency_key IS DISTINCT FROM OLD.confirmation_idempotency_key OR
        NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR
        NEW.number IS DISTINCT FROM OLD.number OR
        NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id OR
        NEW.total IS DISTINCT FROM OLD.total OR
        NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          CONSTRAINT = 'sales_terminal_order_immutable',
          MESSAGE = 'confirmed sales orders only support cancellation';
      END IF;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;--> statement-breakpoint
UPDATE "sales"."quotations" AS "q"
SET "legal_entity_id" = "c"."legal_entity_id"
FROM "sales"."customers" AS "c"
WHERE "q"."status" = 'draft'
  AND "q"."legal_entity_id" IS NULL
  AND "c"."legal_entity_id" IS NOT NULL
  AND "c"."tenant_id" = "q"."tenant_id"
  AND "c"."id" = "q"."customer_id";--> statement-breakpoint
UPDATE "sales"."orders" AS "o"
SET "legal_entity_id" = "c"."legal_entity_id"
FROM "sales"."customers" AS "c"
WHERE "o"."status" = 'draft'
  AND "o"."legal_entity_id" IS NULL
  AND "c"."legal_entity_id" IS NOT NULL
  AND "c"."tenant_id" = "o"."tenant_id"
  AND "c"."id" = "o"."customer_id";--> statement-breakpoint
-- The deferred total checks the update queued would block a later ALTER TABLE in this transaction.
SET CONSTRAINTS ALL IMMEDIATE;--> statement-breakpoint
SET CONSTRAINTS ALL DEFERRED;
