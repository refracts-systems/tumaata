-- owner: settlement
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: keep marks and decisions about repeated bank lines as they were recorded, and keep a
--   suspected or repeated line free of matches (ADR-0184)

CREATE TRIGGER bank_line_repeats_immutable_trigger
BEFORE UPDATE OR DELETE ON settlement.bank_line_repeats
FOR EACH ROW EXECUTE FUNCTION settlement.protect_bank_evidence();
--> statement-breakpoint
CREATE TRIGGER bank_line_repeats_no_truncate_trigger
BEFORE TRUNCATE ON settlement.bank_line_repeats
FOR EACH STATEMENT EXECUTE FUNCTION settlement.protect_bank_evidence();
--> statement-breakpoint
CREATE TRIGGER bank_line_repeat_decisions_immutable_trigger
BEFORE UPDATE OR DELETE ON settlement.bank_line_repeat_decisions
FOR EACH ROW EXECUTE FUNCTION settlement.protect_bank_evidence();
--> statement-breakpoint
CREATE TRIGGER bank_line_repeat_decisions_no_truncate_trigger
BEFORE TRUNCATE ON settlement.bank_line_repeat_decisions
FOR EACH STATEMENT EXECUTE FUNCTION settlement.protect_bank_evidence();
--> statement-breakpoint
CREATE FUNCTION settlement.assert_repeated_line_unmatched()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, settlement
AS $$
BEGIN
  -- Deferred, so it judges the marks, decisions, and matches as committed.
  IF EXISTS (
    SELECT 1 FROM settlement.bank_line_matches m
    WHERE m.tenant_id = NEW.tenant_id AND m.line_id = NEW.line_id AND m.reversed_at IS NULL
  ) AND EXISTS (
    SELECT 1 FROM settlement.bank_line_repeats r
    WHERE r.tenant_id = NEW.tenant_id AND r.line_id = NEW.line_id
      AND coalesce((
        SELECT d.repeated FROM settlement.bank_line_repeat_decisions d
        WHERE d.tenant_id = r.tenant_id AND d.line_id = r.line_id
        ORDER BY d.decision_number DESC LIMIT 1
      ), true)
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'bank_line_repeats_unmatched_check',
      MESSAGE = 'a suspected or repeated bank line cannot be matched';
  END IF;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER bank_line_matches_unmatched_trigger
AFTER INSERT ON settlement.bank_line_matches
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION settlement.assert_repeated_line_unmatched();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER bank_line_repeats_unmatched_trigger
AFTER INSERT ON settlement.bank_line_repeats
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION settlement.assert_repeated_line_unmatched();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER bank_line_repeat_decisions_unmatched_trigger
AFTER INSERT ON settlement.bank_line_repeat_decisions
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION settlement.assert_repeated_line_unmatched();
