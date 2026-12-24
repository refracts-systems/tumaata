-- owners: communication
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4 (custom)
-- rationale: ADR-0189 freezes a queued e-mail and refuses a send after its outcome

CREATE FUNCTION communication.protect_purchase_order_message()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, communication
AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'purchase_order_messages_immutable',
      MESSAGE = 'purchase order messages cannot be deleted';
  END IF;

  IF ROW(NEW.id, NEW.tenant_id, NEW.purchase_order_id, NEW.contact_id, NEW.recipient_address,
         NEW.artifact_id, NEW.subject, NEW.html, NEW.text, NEW.content_hash, NEW.resend_of,
         NEW.resend_reason, NEW.requested_by, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.tenant_id, OLD.purchase_order_id, OLD.contact_id, OLD.recipient_address,
         OLD.artifact_id, OLD.subject, OLD.html, OLD.text, OLD.content_hash, OLD.resend_of,
         OLD.resend_reason, OLD.requested_by, OLD.created_at) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'purchase_order_messages_identity',
      MESSAGE = 'a queued purchase order message cannot change';
  END IF;

  -- A new attempt starts only from the queue, and within a day of the request.
  IF OLD.status = 'queued' AND NEW.status = 'sending'
     AND NEW.attempt_count = OLD.attempt_count + 1
     AND NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
     AND NEW.started_at < OLD.created_at + interval '24 hours' THEN
    RETURN NEW;
  END IF;

  IF ROW(NEW.attempt_count, NEW.attempt_id, NEW.started_at)
     IS NOT DISTINCT FROM ROW(OLD.attempt_count, OLD.attempt_id, OLD.started_at)
     AND ((OLD.status = 'queued' AND NEW.status = 'failed') OR
          (OLD.status = 'sending'
           AND NEW.status IN ('queued', 'accepted', 'failed', 'reconciling'))) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'purchase_order_messages_transition',
    MESSAGE = 'invalid purchase order message transition';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER purchase_order_messages_protect_trigger
BEFORE UPDATE OR DELETE ON communication.purchase_order_messages
FOR EACH ROW EXECUTE FUNCTION communication.protect_purchase_order_message();
--> statement-breakpoint
CREATE TRIGGER purchase_order_messages_no_truncate_trigger
BEFORE TRUNCATE ON communication.purchase_order_messages
FOR EACH STATEMENT EXECUTE FUNCTION communication.protect_purchase_order_message();
