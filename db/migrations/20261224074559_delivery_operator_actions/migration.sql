-- owner: messaging
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0182 records who closed a dead letter or removed a consumer

CREATE TABLE "messaging"."delivery_operator_actions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"action" text NOT NULL,
	"consumer_id" text NOT NULL,
	"entry_type" text,
	"entry" text,
	"failure" text,
	"operator" text NOT NULL,
	"reason" text NOT NULL,
	"database_role" text DEFAULT session_user NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_operator_actions_action_check" CHECK (("action" = 'dead_letter_closed' and "entry" is not null)
        or ("action" = 'consumer_removed' and "entry" is null)),
	CONSTRAINT "delivery_operator_actions_operator_check" CHECK ("operator" ~ '[^[:space:]]'),
	CONSTRAINT "delivery_operator_actions_reason_check" CHECK ("reason" ~ '[^[:space:]]')
);
