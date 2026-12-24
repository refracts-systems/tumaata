-- owners: procurement, authorization
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: ADR-0188. A confirmation keeps a snapshot, which does not change afterwards, also not while
--   cancelling. The function is the line-facts protection with those checks added. Whoever may confirm a
--   purchase order now also reads the parties on it. A role granted for one legal entity cannot hold that
--   read (ADR-0187), so it is left as it is.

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
      NEW.issued_snapshot IS DISTINCT FROM OLD.issued_snapshot OR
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

      IF NEW.issued_snapshot IS NULL THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          CONSTRAINT = 'purchase_order_confirmation_snapshot_check',
          MESSAGE = 'a confirmed purchase order keeps a snapshot of what it said';
      END IF;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;--> statement-breakpoint
INSERT INTO "authorization"."memberships" ("user_account_id", "tenant_id", "capability", "granted_by")
SELECT "m"."user_account_id", "m"."tenant_id", "needed"."capability", "m"."granted_by"
FROM "authorization"."memberships" AS "m"
CROSS JOIN (VALUES ('party.read')) AS "needed" ("capability")
WHERE "m"."capability" = 'procurement.purchase_order.confirm'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "authorization"."role_capabilities" ("tenant_id", "role_id", "capability", "added_by")
SELECT "c"."tenant_id", "c"."role_id", "needed"."capability", "c"."added_by"
FROM "authorization"."role_capabilities" AS "c"
CROSS JOIN (VALUES ('party.read')) AS "needed" ("capability")
WHERE "c"."capability" = 'procurement.purchase_order.confirm'
  AND "c"."removed_at" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "authorization"."role_grants" AS "g"
    WHERE "g"."tenant_id" = "c"."tenant_id" AND "g"."role_id" = "c"."role_id"
      AND "g"."legal_entity_id" IS NOT NULL AND "g"."revoked_at" IS NULL
      AND ("g"."valid_to" IS NULL OR "g"."valid_to" >= current_date)
  )
ON CONFLICT DO NOTHING;
