-- owners: quality
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0230: a recall keeps its lots, who was told, what they answered, and its report when it was closed

CREATE TYPE "quality"."recall_contact_kind" AS ENUM('notified', 'answered');--> statement-breakpoint
CREATE TYPE "quality"."recall_contact_method" AS ENUM('email', 'phone', 'letter', 'visit', 'message');--> statement-breakpoint
CREATE TYPE "quality"."recall_origin" AS ENUM('company', 'supplier', 'authority');--> statement-breakpoint
CREATE TABLE "quality"."recall_answers" (
	"tenant_id" uuid,
	"recall_id" uuid NOT NULL,
	"contact_id" uuid,
	"item_id" uuid,
	"lot" text,
	"held" bigint NOT NULL,
	"gone" bigint NOT NULL,
	CONSTRAINT "recall_answers_pkey" PRIMARY KEY("tenant_id","contact_id","item_id","lot"),
	CONSTRAINT "recall_answers_units_check" CHECK ("held" >= 0 and "gone" >= 0)
);
--> statement-breakpoint
CREATE TABLE "quality"."recall_contacts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"recall_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"kind" "quality"."recall_contact_kind" NOT NULL,
	"method" "quality"."recall_contact_method" NOT NULL,
	"person" text NOT NULL,
	"happened_on" date NOT NULL,
	"note" text,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recall_contacts_recall_key" UNIQUE("tenant_id","recall_id","id"),
	CONSTRAINT "recall_contacts_person_check" CHECK ("person" ~ '\S'),
	CONSTRAINT "recall_contacts_note_check" CHECK ("note" ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "quality"."recall_lots" (
	"tenant_id" uuid,
	"recall_id" uuid,
	"item_id" uuid,
	"lot" text,
	"added_by" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recall_lots_pkey" PRIMARY KEY("tenant_id","recall_id","item_id","lot")
);
--> statement-breakpoint
CREATE TABLE "quality"."recalls" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"number" text NOT NULL,
	"origin" "quality"."recall_origin" NOT NULL,
	"reference" text,
	"reason" text NOT NULL,
	"opened_by" text NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" text,
	"closing_note" text,
	"closing_report" jsonb,
	CONSTRAINT "recalls_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "recalls_number_key" UNIQUE("tenant_id","legal_entity_id","number"),
	CONSTRAINT "recalls_reason_check" CHECK ("reason" ~ '\S'),
	CONSTRAINT "recalls_reference_check" CHECK ("reference" ~ '\S'),
	CONSTRAINT "recalls_closed_check" CHECK (num_nonnulls("closed_at", "closed_by", "closing_report") in (0, 3) and
      ("closing_note" is null or ("closed_at" is not null and "closing_note" ~ '\S')))
);
--> statement-breakpoint
CREATE INDEX "recall_contacts_party_idx" ON "quality"."recall_contacts" ("tenant_id","recall_id","party_id");--> statement-breakpoint
CREATE INDEX "recall_lots_lot_idx" ON "quality"."recall_lots" ("tenant_id","item_id","lot");--> statement-breakpoint
CREATE INDEX "recalls_open_idx" ON "quality"."recalls" ("tenant_id","opened_at");--> statement-breakpoint
ALTER TABLE "quality"."recall_answers" ADD CONSTRAINT "recall_answers_contact_fkey" FOREIGN KEY ("tenant_id","recall_id","contact_id") REFERENCES "quality"."recall_contacts"("tenant_id","recall_id","id");--> statement-breakpoint
ALTER TABLE "quality"."recall_answers" ADD CONSTRAINT "recall_answers_lot_fkey" FOREIGN KEY ("tenant_id","recall_id","item_id","lot") REFERENCES "quality"."recall_lots"("tenant_id","recall_id","item_id","lot");--> statement-breakpoint
ALTER TABLE "quality"."recall_contacts" ADD CONSTRAINT "recall_contacts_recall_fkey" FOREIGN KEY ("tenant_id","recall_id") REFERENCES "quality"."recalls"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "quality"."recall_lots" ADD CONSTRAINT "recall_lots_recall_fkey" FOREIGN KEY ("tenant_id","recall_id") REFERENCES "quality"."recalls"("tenant_id","id");