-- owner: party
-- reviewed: 2026-12-29
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: ADR-0271. A document issued before a change of color reprints with the color it had, so a change is never
--   edited or removed.

CREATE FUNCTION party.protect_document_color()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, party AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '55000', CONSTRAINT = 'legal_entity_document_colors_immutable',
    MESSAGE = 'a change of the document color cannot be changed or removed';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER legal_entity_document_colors_immutable_trigger
BEFORE UPDATE OR DELETE ON party.legal_entity_document_colors
FOR EACH ROW EXECUTE FUNCTION party.protect_document_color();
--> statement-breakpoint
CREATE TRIGGER legal_entity_document_colors_no_truncate_trigger
BEFORE TRUNCATE ON party.legal_entity_document_colors
FOR EACH STATEMENT EXECUTE FUNCTION party.protect_document_color();
