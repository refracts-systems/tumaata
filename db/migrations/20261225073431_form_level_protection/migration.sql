-- owners: document_templates
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: ADR-0237. A form keeps its level and its origin, so that no save can turn a simple form into an
--   advanced one or back. The only way from one to the other is a new form.

CREATE FUNCTION document_templates.protect_level()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, document_templates AS $$
BEGIN
  IF (OLD.draft ? 'simple') IS DISTINCT FROM (NEW.draft ? 'simple') OR
    NEW.origin_id IS DISTINCT FROM OLD.origin_id OR
    NEW.origin_revision IS DISTINCT FROM OLD.origin_revision THEN
    RAISE EXCEPTION USING ERRCODE = '55000', CONSTRAINT = 'document_templates_level_fixed',
      MESSAGE = 'a form keeps its level and the simple form it started from';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER templates_level_fixed_trigger
BEFORE UPDATE ON document_templates.templates
FOR EACH ROW EXECUTE FUNCTION document_templates.protect_level();
