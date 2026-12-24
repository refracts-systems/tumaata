-- owners: system, party, sales, product, inventory
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0201 finds names by the start of their words, without case or accents

-- The migration runner made it already; this keeps the file complete when it is applied by itself.
CREATE SCHEMA IF NOT EXISTS system;--> statement-breakpoint
-- The words of a text. The collation is fixed, so an index never depends on the server's locale.
CREATE FUNCTION system.search_words(value text) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT coalesce(array_remove(string_to_array(
    regexp_replace(
      regexp_replace(
        lower(regexp_replace(normalize(value, NFKD), '[\u0300-\u036f]', '', 'g') COLLATE pg_catalog.pg_c_utf8),
        '([\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af])', ' \1 ', 'g'),
      '[^[:alnum:]]+', ' ', 'g'),
    ' '), ''), '{}')
$$;--> statement-breakpoint
CREATE FUNCTION system.search_vector(value text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT array_to_tsvector(system.search_words(value)) $$;--> statement-breakpoint
-- Null, which matches nothing, when no word has three letters. A letter of a script that is written
-- without spaces is a word by itself and is enough.
CREATE FUNCTION system.search_query(value text) RETURNS tsquery
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN bool_or(length(word) >= 3 OR word ~ '[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]')
      THEN string_agg('''' || word || ''':*', ' & ')::tsquery
  END
  FROM unnest(system.search_words(value)) AS word
$$;--> statement-breakpoint
CREATE INDEX "customers_search_idx" ON "sales"."customers" USING gin (system.search_vector(("name" || ' ' || "email")));--> statement-breakpoint
CREATE INDEX "items_search_idx" ON "inventory"."items" USING gin (system.search_vector(("sku" || ' ' || "name")));--> statement-breakpoint
CREATE INDEX "parties_search_idx" ON "party"."parties" USING gin (system.search_vector("name"));--> statement-breakpoint
CREATE INDEX "products_search_idx" ON "product"."products" USING gin (system.search_vector(("code" || ' ' || "name")));