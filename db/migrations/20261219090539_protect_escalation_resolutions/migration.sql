-- owners: communication
-- reviewed: 2026-12-19
-- generated-by: drizzle-kit 1.0.0-rc.4 (custom)
-- rationale: ADR-0141 records one decision per message that waits for an operator, and never changes it

CREATE FUNCTION communication.protect_escalation_resolution()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, communication
AS $$
DECLARE
  message_status text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'escalation_resolutions_immutable',
      MESSAGE = 'a recorded escalation resolution cannot change';
  END IF;

  -- No transition leaves 'failed' or 'reconciling', so the status read here stays true.
  SELECT status INTO message_status FROM communication.escalation_messages
  WHERE tenant_id = NEW.tenant_id AND id = NEW.message_id;

  -- A missing message is left to the foreign key.
  IF message_status IS NOT NULL
     AND message_status <> 'reconciling'
     AND NOT (message_status = 'failed' AND NEW.resolution <> 'delivered') THEN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'escalation_resolutions_waiting',
      MESSAGE = 'the escalation message does not wait for this decision';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER escalation_resolutions_protect_trigger
BEFORE INSERT OR UPDATE OR DELETE ON communication.escalation_resolutions
FOR EACH ROW EXECUTE FUNCTION communication.protect_escalation_resolution();
--> statement-breakpoint
CREATE TRIGGER escalation_resolutions_no_truncate_trigger
BEFORE TRUNCATE ON communication.escalation_resolutions
FOR EACH STATEMENT EXECUTE FUNCTION communication.protect_escalation_resolution();
