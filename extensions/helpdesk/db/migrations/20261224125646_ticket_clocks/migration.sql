-- owners: helpdesk
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0198 gives a ticket messages, clocks made of segments, and targets per priority and category

CREATE TYPE "helpdesk"."clock_metric" AS ENUM('first_response', 'resolution');--> statement-breakpoint
CREATE TYPE "helpdesk"."segment_cause" AS ENUM('started', 'asked', 'answered', 'review_due', 'resumed', 'reprioritized');--> statement-breakpoint
CREATE TYPE "helpdesk"."segment_mode" AS ENUM('running', 'paused');--> statement-breakpoint
CREATE TYPE "helpdesk"."target_source" AS ENUM('category', 'priority', 'default');--> statement-breakpoint
ALTER TYPE "helpdesk"."ticket_event_kind" ADD VALUE 'reprioritized';--> statement-breakpoint
ALTER TYPE "helpdesk"."ticket_event_kind" ADD VALUE 'asked';--> statement-breakpoint
ALTER TYPE "helpdesk"."ticket_event_kind" ADD VALUE 'answered';--> statement-breakpoint
CREATE TABLE "helpdesk"."clock_segments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"clock_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"mode" "helpdesk"."segment_mode" NOT NULL,
	"cause" "helpdesk"."segment_cause" NOT NULL,
	"actor" text NOT NULL,
	"note" text,
	"message_id" uuid,
	"review_at" timestamp with time zone,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "clock_segments_position_key" UNIQUE("tenant_id","clock_id","position"),
	CONSTRAINT "clock_segments_order_check" CHECK ("ended_at" >= "started_at"),
	CONSTRAINT "clock_segments_evidence_check" CHECK ("mode" = 'running' or
      ("message_id" is not null and "review_at" is not null and "note" is not null))
);
--> statement-breakpoint
CREATE TABLE "helpdesk"."service_targets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"category" text,
	"priority" "helpdesk"."ticket_priority" NOT NULL,
	"first_response_minutes" integer,
	"resolution_minutes" integer NOT NULL,
	"set_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_targets_promise_key" UNIQUE NULLS NOT DISTINCT("tenant_id","legal_entity_id","category","priority"),
	CONSTRAINT "service_targets_minutes_check" CHECK ("resolution_minutes" > 0 and ("first_response_minutes" is null or "first_response_minutes" > 0))
);
--> statement-breakpoint
CREATE TABLE "helpdesk"."ticket_clocks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"metric" "helpdesk"."clock_metric" NOT NULL,
	"cycle" smallint NOT NULL,
	"target_minutes" integer,
	"target_source" "helpdesk"."target_source" NOT NULL,
	"target_since" timestamp with time zone NOT NULL,
	"hours" jsonb NOT NULL,
	"finished_at" timestamp with time zone,
	"breached_at" timestamp with time zone,
	CONSTRAINT "ticket_clocks_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ticket_clocks_cycle_key" UNIQUE("tenant_id","ticket_id","metric","cycle"),
	CONSTRAINT "ticket_clocks_target_check" CHECK ("target_minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "helpdesk"."ticket_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"author" text NOT NULL,
	"to_requester" boolean NOT NULL,
	"body" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ticket_messages_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ticket_messages_body_check" CHECK ("body" ~ '[^[:space:]]')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "clock_segments_open_key" ON "helpdesk"."clock_segments" ("tenant_id","clock_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "ticket_messages_ticket_idx" ON "helpdesk"."ticket_messages" ("tenant_id","ticket_id","sent_at");--> statement-breakpoint
ALTER TABLE "helpdesk"."clock_segments" ADD CONSTRAINT "clock_segments_clock_fkey" FOREIGN KEY ("tenant_id","clock_id") REFERENCES "helpdesk"."ticket_clocks"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "helpdesk"."clock_segments" ADD CONSTRAINT "clock_segments_message_fkey" FOREIGN KEY ("tenant_id","message_id") REFERENCES "helpdesk"."ticket_messages"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "helpdesk"."ticket_clocks" ADD CONSTRAINT "ticket_clocks_ticket_fkey" FOREIGN KEY ("tenant_id","ticket_id") REFERENCES "helpdesk"."tickets"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "helpdesk"."ticket_messages" ADD CONSTRAINT "ticket_messages_ticket_fkey" FOREIGN KEY ("tenant_id","ticket_id") REFERENCES "helpdesk"."tickets"("tenant_id","id");--> statement-breakpoint
CREATE TRIGGER "ticket_messages_append_only_trigger"
BEFORE UPDATE OR DELETE ON "helpdesk"."ticket_messages"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."refuse_history_change"();--> statement-breakpoint
CREATE TRIGGER "ticket_messages_no_truncate_trigger"
BEFORE TRUNCATE ON "helpdesk"."ticket_messages"
FOR EACH STATEMENT EXECUTE FUNCTION "helpdesk"."refuse_history_change"();--> statement-breakpoint
CREATE FUNCTION "helpdesk"."keep_clock_segment"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.ended_at IS NULL AND to_jsonb(NEW) - 'ended_at' = to_jsonb(OLD) - 'ended_at' THEN RETURN NEW; END IF; RAISE EXCEPTION 'a clock segment is append-only; only its end is filled in' USING ERRCODE = '55000'; END; $$;--> statement-breakpoint
CREATE TRIGGER "clock_segments_append_only_trigger"
BEFORE UPDATE ON "helpdesk"."clock_segments"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."keep_clock_segment"();--> statement-breakpoint
CREATE TRIGGER "clock_segments_no_delete_trigger"
BEFORE DELETE ON "helpdesk"."clock_segments"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."refuse_history_change"();--> statement-breakpoint
CREATE TRIGGER "clock_segments_no_truncate_trigger"
BEFORE TRUNCATE ON "helpdesk"."clock_segments"
FOR EACH STATEMENT EXECUTE FUNCTION "helpdesk"."refuse_history_change"();--> statement-breakpoint
CREATE FUNCTION "helpdesk"."keep_ticket_clock"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.finished_at IS NULL AND NEW.hours = OLD.hours AND (OLD.breached_at IS NULL OR NEW.breached_at = OLD.breached_at) THEN RETURN NEW; END IF; RAISE EXCEPTION 'a finished clock, the hours of a clock, and a breach never change' USING ERRCODE = '55000'; END; $$;--> statement-breakpoint
CREATE TRIGGER "ticket_clocks_append_only_trigger"
BEFORE UPDATE ON "helpdesk"."ticket_clocks"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."keep_ticket_clock"();--> statement-breakpoint
CREATE TRIGGER "ticket_clocks_no_delete_trigger"
BEFORE DELETE ON "helpdesk"."ticket_clocks"
FOR EACH ROW EXECUTE FUNCTION "helpdesk"."refuse_history_change"();--> statement-breakpoint
CREATE TRIGGER "ticket_clocks_no_truncate_trigger"
BEFORE TRUNCATE ON "helpdesk"."ticket_clocks"
FOR EACH STATEMENT EXECUTE FUNCTION "helpdesk"."refuse_history_change"();
