-- owners: procurement, authorization
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: ADR-0188. A confirmation needs the currency and legal entity recorded on the draft, and
--   neither they nor the number change afterwards, also not while cancelling. The function is the
--   2026-08-22 cancellation hardening with those columns added. Drafts take the legal entity of their
--   supplier relationship; confirmed and cancelled orders are left as they are. Whoever may create or
--   confirm a purchase order now also needs to read the base currency and the supplier relationship.

CREATE OR REPLACE FUNCTION procurement.protect_purchase_order_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, procurement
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
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;--> statement-breakpoint
UPDATE "procurement"."purchase_orders" AS "o"
SET "legal_entity_id" = "r"."legal_entity_id"
FROM "procurement"."supplier_accounts" AS "a"
JOIN "party"."party_relationships" AS "r"
  ON "r"."tenant_id" = "a"."tenant_id" AND "r"."id" = "a"."supplier_relationship_id"
WHERE "o"."status" = 'draft'
  AND "a"."tenant_id" = "o"."tenant_id"
  AND "a"."id" = "o"."supplier_account_id";--> statement-breakpoint
-- The deferred total checks the update queued would block a later ALTER TABLE in this transaction.
SET CONSTRAINTS ALL IMMEDIATE;--> statement-breakpoint
SET CONSTRAINTS ALL DEFERRED;--> statement-breakpoint
INSERT INTO "authorization"."memberships" ("user_account_id", "tenant_id", "capability", "granted_by")
SELECT "m"."user_account_id", "m"."tenant_id", "needed"."capability", "m"."granted_by"
FROM "authorization"."memberships" AS "m"
CROSS JOIN (VALUES ('accounting.legal_entity.read'), ('party.party_relationship.read')) AS "needed" ("capability")
WHERE "m"."capability" IN ('procurement.purchase_order.create', 'procurement.purchase_order.confirm')
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "authorization"."role_capabilities" ("tenant_id", "role_id", "capability", "added_by")
SELECT "c"."tenant_id", "c"."role_id", "needed"."capability", "c"."added_by"
FROM "authorization"."role_capabilities" AS "c"
CROSS JOIN (VALUES ('accounting.legal_entity.read'), ('party.party_relationship.read')) AS "needed" ("capability")
WHERE "c"."capability" IN ('procurement.purchase_order.create', 'procurement.purchase_order.confirm')
  AND "c"."removed_at" IS NULL
ON CONFLICT DO NOTHING;
