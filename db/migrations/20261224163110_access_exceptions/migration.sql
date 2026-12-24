-- owners: authorization
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0199 keeps who may hold two conflicting duties until when, emergency grants that end by themselves with what they were used for and their review, and how long a tenant lets them last

CREATE TABLE "authorization"."access_policies" (
	"tenant_id" uuid PRIMARY KEY,
	"emergency_hours" integer NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_policies_emergency_hours_check" CHECK ("emergency_hours" between 1 and 72)
);
--> statement-breakpoint
CREATE TABLE "authorization"."duty_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"user_account_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"owner" uuid NOT NULL,
	"reason" text NOT NULL,
	"valid_to" date NOT NULL,
	"given_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	CONSTRAINT "duty_exceptions_reason_check" CHECK ("reason" ~ '\S'),
	CONSTRAINT "duty_exceptions_end_check" CHECK (("ended_at" is null) = ("ended_by" is null))
);
--> statement-breakpoint
CREATE TABLE "authorization"."emergency_reviews" (
	"tenant_id" uuid,
	"grant_id" uuid,
	"justified" boolean NOT NULL,
	"note" text NOT NULL,
	"reviewed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "emergency_reviews_pkey" PRIMARY KEY("tenant_id","grant_id"),
	CONSTRAINT "emergency_reviews_note_check" CHECK ("note" ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "authorization"."emergency_uses" (
	"tenant_id" uuid,
	"grant_id" uuid,
	"capability" text,
	"first_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "emergency_uses_pkey" PRIMARY KEY("tenant_id","grant_id","capability")
);
--> statement-breakpoint
ALTER TABLE "authorization"."role_grants" ADD COLUMN "emergency" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "authorization"."role_grants" ADD COLUMN "ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "authorization"."duty_rules" ADD CONSTRAINT "duty_rules_tenant_id_id_key" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "authorization"."role_grants" ADD CONSTRAINT "role_grants_tenant_id_id_key" UNIQUE("tenant_id","id");--> statement-breakpoint
CREATE INDEX "duty_exceptions_rule_idx" ON "authorization"."duty_exceptions" ("tenant_id","rule_id","user_account_id") WHERE "ended_at" is null;--> statement-breakpoint
ALTER TABLE "authorization"."access_policies" ADD CONSTRAINT "access_policies_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."duty_exceptions" ADD CONSTRAINT "duty_exceptions_rule_fkey" FOREIGN KEY ("tenant_id","rule_id") REFERENCES "authorization"."duty_rules"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."duty_exceptions" ADD CONSTRAINT "duty_exceptions_member_fkey" FOREIGN KEY ("user_account_id","tenant_id") REFERENCES "authorization"."tenant_memberships"("user_account_id","tenant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."emergency_reviews" ADD CONSTRAINT "emergency_reviews_grant_fkey" FOREIGN KEY ("tenant_id","grant_id") REFERENCES "authorization"."role_grants"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."emergency_uses" ADD CONSTRAINT "emergency_uses_grant_fkey" FOREIGN KEY ("tenant_id","grant_id") REFERENCES "authorization"."role_grants"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."role_grants" ADD CONSTRAINT "role_grants_emergency_check" CHECK (("ends_at" is not null) = "emergency" and
      (not "emergency" or ("user_account_id" is not null and "valid_to" is null
      and "ends_at" <= "created_at" + interval '72 hours')));