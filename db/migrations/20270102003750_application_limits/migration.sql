-- owners: authorization
-- reviewed: 2027-01-02
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: How often and how far an application may go, and for which people it acts (ADR-0316).
CREATE TABLE "authorization"."application_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"user_account_id" uuid,
	"capability" text NOT NULL,
	"request_id" uuid NOT NULL,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "authorization"."application_consents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"user_account_id" uuid NOT NULL,
	"scopes" text[] NOT NULL,
	"last_used_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "application_consents_scopes_check" CHECK (cardinality("scopes") > 0)
);
--> statement-breakpoint
CREATE TABLE "authorization"."application_limits" (
	"tenant_id" uuid,
	"application_id" uuid,
	"capability" text,
	"per_day" integer,
	"until" date,
	"counted_on" date,
	"counted" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "application_limits_pkey" PRIMARY KEY("tenant_id","application_id","capability"),
	CONSTRAINT "application_limits_some_check" CHECK ("per_day" is not null or "until" is not null),
	CONSTRAINT "application_limits_per_day_check" CHECK ("per_day" > 0)
);
--> statement-breakpoint
CREATE TABLE "authorization"."application_rates" (
	"tenant_id" uuid,
	"application_id" uuid,
	"used_until" timestamp with time zone NOT NULL,
	CONSTRAINT "application_rates_pkey" PRIMARY KEY("tenant_id","application_id")
);
--> statement-breakpoint
ALTER TABLE "authorization"."application_capabilities" ADD COLUMN "for_people" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "authorization"."application_capabilities" DROP CONSTRAINT "application_capabilities_key";--> statement-breakpoint
ALTER TABLE "authorization"."application_capabilities" ADD CONSTRAINT "application_capabilities_key" UNIQUE NULLS NOT DISTINCT("tenant_id","application_id","capability","legal_entity_id","for_people");--> statement-breakpoint
CREATE UNIQUE INDEX "application_changes_request_key" ON "authorization"."application_changes" ("tenant_id","application_id","request_id","capability");--> statement-breakpoint
CREATE INDEX "application_changes_latest_idx" ON "authorization"."application_changes" ("tenant_id","application_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "application_consents_now_key" ON "authorization"."application_consents" ("tenant_id","application_id","user_account_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "application_consents_person_idx" ON "authorization"."application_consents" ("user_account_id","tenant_id");--> statement-breakpoint
ALTER TABLE "authorization"."application_changes" ADD CONSTRAINT "application_changes_application_fkey" FOREIGN KEY ("tenant_id","application_id") REFERENCES "authorization"."applications"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."application_consents" ADD CONSTRAINT "application_consents_application_fkey" FOREIGN KEY ("tenant_id","application_id") REFERENCES "authorization"."applications"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."application_consents" ADD CONSTRAINT "application_consents_member_fkey" FOREIGN KEY ("user_account_id","tenant_id") REFERENCES "authorization"."tenant_memberships"("user_account_id","tenant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."application_limits" ADD CONSTRAINT "application_limits_application_fkey" FOREIGN KEY ("tenant_id","application_id") REFERENCES "authorization"."applications"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."application_rates" ADD CONSTRAINT "application_rates_application_fkey" FOREIGN KEY ("tenant_id","application_id") REFERENCES "authorization"."applications"("tenant_id","id") ON DELETE CASCADE;