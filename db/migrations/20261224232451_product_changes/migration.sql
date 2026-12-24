-- owners: product
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0220 changes the name, category and use of a product only with a kept reason.

CREATE TABLE "product"."product_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"name_before" text NOT NULL,
	"category_before" text,
	"active_before" boolean NOT NULL,
	"reason" text NOT NULL,
	"changed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_changes_reason_check" CHECK ("reason" ~ '[^[:space:]]')
);
--> statement-breakpoint
CREATE INDEX "product_changes_product_idx" ON "product"."product_changes" ("tenant_id","product_id");--> statement-breakpoint
ALTER TABLE "product"."product_changes" ADD CONSTRAINT "product_changes_product_fkey" FOREIGN KEY ("tenant_id","product_id") REFERENCES "product"."products"("tenant_id","id");--> statement-breakpoint
CREATE FUNCTION product.require_product_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, product
AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.code, NEW.type, NEW.unit_of_measure)
      IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.code, OLD.type, OLD.unit_of_measure) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      CONSTRAINT = 'products_identity_fixed',
      MESSAGE = 'the code, type and unit of a product do not change';
  END IF;

  IF (NEW.name, NEW.category, NEW.active) IS DISTINCT FROM (OLD.name, OLD.category, OLD.active)
    AND NOT EXISTS (SELECT FROM product.product_changes change
      WHERE change.tenant_id = OLD.tenant_id AND change.product_id = OLD.id
        AND change.created_at = now()
        AND (change.name_before, change.category_before, change.active_before)
          IS NOT DISTINCT FROM (OLD.name, OLD.category, OLD.active)) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      CONSTRAINT = 'products_change_required',
      MESSAGE = 'a product changes only with a record that keeps what it was';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER product_products_change_trigger
BEFORE UPDATE ON product.products
FOR EACH ROW EXECUTE FUNCTION product.require_product_change();--> statement-breakpoint
CREATE FUNCTION product.protect_product_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, product
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = 'product_changes_immutable',
    MESSAGE = 'changes of a product are only added';
END;
$$;--> statement-breakpoint
CREATE TRIGGER product_product_changes_immutable_trigger
BEFORE UPDATE OR DELETE ON product.product_changes
FOR EACH ROW EXECUTE FUNCTION product.protect_product_changes();--> statement-breakpoint
CREATE TRIGGER product_product_changes_no_truncate_trigger
BEFORE TRUNCATE ON product.product_changes
FOR EACH STATEMENT EXECUTE FUNCTION product.protect_product_changes();
