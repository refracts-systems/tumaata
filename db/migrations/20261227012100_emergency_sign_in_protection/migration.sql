-- owners: authorization
-- reviewed: 2026-12-27
-- generated-by: drizzle-kit 1.0.0-rc.4 --custom
-- rationale: ADR-0239. The record of an emergency sign-in keeps what happened. The only change it takes is its one
--   review, and an accepted account keeps the person and the subject that were accepted.

CREATE FUNCTION "authorization".protect_emergency_sign_in()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, "authorization" AS $$
BEGIN
  IF OLD.reviewed_at IS NOT NULL OR
    (to_jsonb(NEW) - ARRAY['justified', 'note', 'reviewed_by', 'reviewed_at']) IS DISTINCT FROM
    (to_jsonb(OLD) - ARRAY['justified', 'note', 'reviewed_by', 'reviewed_at']) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', CONSTRAINT = 'emergency_sign_ins_fixed',
      MESSAGE = 'an emergency sign-in only takes its one review';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER emergency_sign_ins_fixed_trigger
BEFORE UPDATE ON "authorization".emergency_sign_ins
FOR EACH ROW EXECUTE FUNCTION "authorization".protect_emergency_sign_in();
--> statement-breakpoint
CREATE FUNCTION "authorization".protect_emergency_account()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, "authorization" AS $$
BEGIN
  IF OLD.ended_at IS NOT NULL OR
    (OLD.accepted_at IS NOT NULL AND NEW.accepted_at IS DISTINCT FROM OLD.accepted_at) OR
    (to_jsonb(NEW) - ARRAY['accepted_at', 'ended_at', 'ended_by']) IS DISTINCT FROM
    (to_jsonb(OLD) - ARRAY['accepted_at', 'ended_at', 'ended_by']) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', CONSTRAINT = 'emergency_accounts_fixed',
      MESSAGE = 'an emergency account keeps its person and subject; end it and designate a new one';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER emergency_accounts_fixed_trigger
BEFORE UPDATE ON "authorization".emergency_accounts
FOR EACH ROW EXECUTE FUNCTION "authorization".protect_emergency_account();
