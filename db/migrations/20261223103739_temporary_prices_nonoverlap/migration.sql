-- owners: sales
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4 (custom)
-- rationale: ADR-0181 allows at most one temporary price of a product on a list per day

ALTER TABLE "sales"."price_list_items"
  ADD CONSTRAINT "price_list_items_temporary_no_overlap"
  EXCLUDE USING gist (
    "tenant_id" WITH =,
    "price_list_id" WITH =,
    "product_id" WITH =,
    daterange("effective_from", "effective_to", '[]') WITH &&
  )
  WHERE ("effective_to" IS NOT NULL);
