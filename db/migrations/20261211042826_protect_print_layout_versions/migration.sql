-- owners: print_layouts
-- reviewed: 2026-12-11
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: a print layout version is immutable once saved, so an issued document that recorded it
--   reprints the same (ADR-0173). A change is a new version.

CREATE FUNCTION print_layouts.protect_print_layout_versions()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, print_layouts AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '55000', CONSTRAINT = 'print_layout_versions_immutable',
    MESSAGE = 'a print layout version cannot be changed or removed; save a new version';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER print_layout_versions_immutable_trigger
BEFORE UPDATE OR DELETE ON print_layouts.print_layout_versions
FOR EACH ROW EXECUTE FUNCTION print_layouts.protect_print_layout_versions();
--> statement-breakpoint
CREATE TRIGGER print_layout_versions_no_truncate_trigger
BEFORE TRUNCATE ON print_layouts.print_layout_versions
FOR EACH STATEMENT EXECUTE FUNCTION print_layouts.protect_print_layout_versions();
