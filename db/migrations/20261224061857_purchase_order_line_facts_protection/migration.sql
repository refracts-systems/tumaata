-- owners: procurement, authorization
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: ADR-0188. A confirmation needs the position, unit, and tax of every line, and they and the
--   totals do not change afterwards, also not while cancelling. The function is the 2026-12-24 currency
--   protection with those checks added; the tax terms get the protection their lines have. Lines of a
--   draft take the order they are read in and the unit of their product; an item that is not a product
--   keeps none. Whoever may create or confirm a purchase order now also reads products and tax codes. A
--   role granted for one legal entity cannot hold those reads (ADR-0187), so it is left as it is.

CREATE OR REPLACE FUNCTION procurement.protect_purchase_order_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, procurement
AS $$
DECLARE
  lines_complete boolean;
  line_tax numeric;
BEGIN
  IF TG_OP = 'UPDATE'
    AND OLD.status::text IS DISTINCT FROM NEW.status::text
    AND NOT (
      (OLD.status::text = 'draft' AND NEW.status::text = 'confirmed') OR
      (OLD.status::text = 'confirmed' AND NEW.status::text = 'cancelled')
    ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'purchase_order_state_transition_check',
      MESSAGE = 'invalid purchase order state transition';
  END IF;

  IF TG_OP = 'DELETE' AND OLD.status::text IN ('confirmed', 'cancelled') THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'purchase_order_confirmed_immutable',
      MESSAGE = 'confirmed and cancelled purchase orders are immutable';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status::text = 'cancelled' THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        CONSTRAINT = 'purchase_order_confirmed_immutable',
        MESSAGE = 'cancelled purchase orders are immutable';
    END IF;

    IF OLD.status::text = 'confirmed' AND (
      NEW.status::text <> 'cancelled' OR
      NEW.id IS DISTINCT FROM OLD.id OR
      NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR
      NEW.supplier_account_id IS DISTINCT FROM OLD.supplier_account_id OR
      NEW.confirmation_idempotency_key IS DISTINCT FROM OLD.confirmation_idempotency_key OR
      NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR
      NEW.number IS DISTINCT FROM OLD.number OR
      NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id OR
      NEW.currency IS DISTINCT FROM OLD.currency OR
      NEW.tax_total IS DISTINCT FROM OLD.tax_total OR
      NEW.grand_total IS DISTINCT FROM OLD.grand_total OR
      NEW.total IS DISTINCT FROM OLD.total OR
      NEW.created_at IS DISTINCT FROM OLD.created_at
    ) THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        CONSTRAINT = 'purchase_order_confirmed_immutable',
        MESSAGE = 'confirmed purchase orders only support cancellation';
    END IF;

    IF OLD.status::text = 'draft' AND NEW.status::text = 'confirmed' THEN
      IF NEW.id IS DISTINCT FROM OLD.id OR
        NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR
        NEW.supplier_account_id IS DISTINCT FROM OLD.supplier_account_id OR
        NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id OR
        NEW.currency IS DISTINCT FROM OLD.currency OR
        NEW.total IS DISTINCT FROM OLD.total OR
        NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          CONSTRAINT = 'purchase_order_confirmed_immutable',
          MESSAGE = 'purchase order facts cannot change during confirmation';
      END IF;

      IF NEW.currency IS NULL OR NEW.legal_entity_id IS NULL THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          CONSTRAINT = 'purchase_order_confirmation_facts_check',
          MESSAGE = 'a confirmed purchase order records its currency and legal entity';
      END IF;

      -- The lines cannot change meanwhile: a change of one locks this row first.
      SELECT
        coalesce(bool_and(
          l.position IS NOT NULL AND l.unit_of_measure IS NOT NULL AND
          t.net_amount IS NOT NULL AND t.net_amount = l.quantity::numeric * l.unit_price
        ), false),
        sum(t.tax_amount)
      INTO lines_complete, line_tax
      FROM procurement.purchase_order_lines AS l
      LEFT JOIN procurement.purchase_order_line_terms AS t
        ON t.tenant_id = l.tenant_id AND t.purchase_order_line_id = l.id
      WHERE l.tenant_id = NEW.tenant_id AND l.purchase_order_id = NEW.id;

      IF NOT lines_complete OR NEW.tax_total IS NULL OR NEW.tax_total <> line_tax THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          CONSTRAINT = 'purchase_order_confirmation_lines_check',
          MESSAGE = 'a confirmed purchase order records the position, unit, and tax of its lines';
      END IF;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;--> statement-breakpoint
CREATE TRIGGER purchase_order_line_terms_mutation_trigger
BEFORE INSERT OR UPDATE OR DELETE ON procurement.purchase_order_line_terms
FOR EACH ROW EXECUTE FUNCTION procurement.protect_confirmed_purchase_order_line();--> statement-breakpoint
CREATE TRIGGER purchase_order_line_terms_no_truncate_trigger
BEFORE TRUNCATE ON procurement.purchase_order_line_terms
FOR EACH STATEMENT EXECUTE FUNCTION procurement.refuse_truncate();--> statement-breakpoint
UPDATE "procurement"."purchase_order_lines" AS "l"
SET "position" = "ordered"."position", "unit_of_measure" = "ordered"."unit_of_measure"
FROM (
  SELECT "line"."id", "product"."unit_of_measure",
    row_number() OVER (PARTITION BY "line"."purchase_order_id" ORDER BY "line"."id") AS "position"
  FROM "procurement"."purchase_order_lines" AS "line"
  JOIN "procurement"."purchase_orders" AS "o"
    ON "o"."tenant_id" = "line"."tenant_id" AND "o"."id" = "line"."purchase_order_id"
  LEFT JOIN "product"."products" AS "product"
    ON "product"."tenant_id" = "line"."tenant_id" AND "product"."id" = "line"."item_id"
  WHERE "o"."status" = 'draft'
) AS "ordered"
WHERE "l"."id" = "ordered"."id";--> statement-breakpoint
-- The deferred checks the update queued would block a later ALTER TABLE in this transaction.
SET CONSTRAINTS ALL IMMEDIATE;--> statement-breakpoint
SET CONSTRAINTS ALL DEFERRED;--> statement-breakpoint
INSERT INTO "authorization"."memberships" ("user_account_id", "tenant_id", "capability", "granted_by")
SELECT "m"."user_account_id", "m"."tenant_id", "needed"."capability", "m"."granted_by"
FROM "authorization"."memberships" AS "m"
CROSS JOIN (VALUES ('product.product.read'), ('tax.tax_code.read')) AS "needed" ("capability")
WHERE "m"."capability" IN ('procurement.purchase_order.create', 'procurement.purchase_order.confirm')
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "authorization"."role_capabilities" ("tenant_id", "role_id", "capability", "added_by")
SELECT "c"."tenant_id", "c"."role_id", "needed"."capability", "c"."added_by"
FROM "authorization"."role_capabilities" AS "c"
CROSS JOIN (VALUES ('product.product.read'), ('tax.tax_code.read')) AS "needed" ("capability")
WHERE "c"."capability" IN ('procurement.purchase_order.create', 'procurement.purchase_order.confirm')
  AND "c"."removed_at" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "authorization"."role_grants" AS "g"
    WHERE "g"."tenant_id" = "c"."tenant_id" AND "g"."role_id" = "c"."role_id"
      AND "g"."legal_entity_id" IS NOT NULL AND "g"."revoked_at" IS NULL
      AND ("g"."valid_to" IS NULL OR "g"."valid_to" >= current_date)
  )
ON CONFLICT DO NOTHING;
