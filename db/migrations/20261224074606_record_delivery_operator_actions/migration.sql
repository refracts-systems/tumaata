-- owner: messaging
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4 (custom)
-- rationale: ADR-0182 gives an operator one step that acts and records it, and keeps the record

CREATE FUNCTION messaging.refuse_operator_action_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'delivery operator actions are append-only' USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER delivery_operator_actions_append_only_trigger
BEFORE UPDATE OR DELETE ON messaging.delivery_operator_actions
FOR EACH ROW EXECUTE FUNCTION messaging.refuse_operator_action_change();
--> statement-breakpoint
CREATE TRIGGER delivery_operator_actions_no_truncate_trigger
BEFORE TRUNCATE ON messaging.delivery_operator_actions
FOR EACH STATEMENT EXECUTE FUNCTION messaging.refuse_operator_action_change();
--> statement-breakpoint
-- Gives a failed event up. The caller's own privileges apply.
CREATE FUNCTION messaging.close_dead_letter(dead_letter_id bigint, operator text, reason text)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  closed pgque.dead_letter;
  action_id uuid;
BEGIN
  DELETE FROM pgque.dead_letter WHERE dl_id = dead_letter_id RETURNING * INTO closed;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'dead letter % does not exist', dead_letter_id USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO messaging.delivery_operator_actions
    (action, consumer_id, entry_type, entry, failure, operator, reason)
  SELECT 'dead_letter_closed', co_name, closed.ev_type, coalesce(closed.ev_data, ''),
    closed.dl_reason, close_dead_letter.operator, close_dead_letter.reason
  FROM pgque.consumer WHERE co_id = closed.dl_consumer_id
  RETURNING id INTO STRICT action_id;

  RETURN action_id;
END;
$$;
--> statement-breakpoint
-- Gives a consumer's position up. PgQue drops the consumer's dead letters with it, so those are
-- sent again or closed first.
CREATE FUNCTION messaging.remove_event_consumer(consumer_id text, operator text, reason text)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  removed_id integer;
  action_id uuid;
BEGIN
  -- The lock also keeps new dead letters of this consumer out.
  SELECT co_id INTO removed_id FROM pgque.consumer
  WHERE co_name = remove_event_consumer.consumer_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'event consumer % does not exist', consumer_id USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (SELECT 1 FROM pgque.dead_letter WHERE dl_consumer_id = removed_id) THEN
    RAISE EXCEPTION 'event consumer % still has dead letters', consumer_id USING ERRCODE = '55000';
  END IF;

  IF pgque.unsubscribe('tumaata_events', consumer_id) = 0 THEN
    RAISE EXCEPTION 'event consumer % has no position', consumer_id USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO messaging.delivery_operator_actions (action, consumer_id, operator, reason)
  VALUES ('consumer_removed', remove_event_consumer.consumer_id, remove_event_consumer.operator,
    remove_event_consumer.reason)
  RETURNING id INTO action_id;

  RETURN action_id;
END;
$$;
