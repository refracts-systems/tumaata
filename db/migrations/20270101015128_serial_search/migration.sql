-- owners: system, inventory
-- reviewed: 2027-01-01
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0300 finds a serial by any part of it, as it can still be read on a torn label. A word index finds only
-- the start of a word, so this one uses trigrams.

CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
-- A number without case and punctuation. The collation is fixed, so an index never depends on the server's locale.
CREATE FUNCTION system.search_number(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT regexp_replace(lower(normalize(value, NFKC) COLLATE pg_catalog.pg_c_utf8), '[^[:alnum:]]+', '', 'g')
$$;--> statement-breakpoint
CREATE INDEX "serial_units_search_idx" ON "inventory"."serial_units" USING gin (system.search_number("serial") gin_trgm_ops);
