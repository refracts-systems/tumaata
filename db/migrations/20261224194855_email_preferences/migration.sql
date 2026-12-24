-- owners: communication
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0201 lets a user turn off a kind of e-mail that the tenant does not require

CREATE TABLE "communication"."email_preferences" (
	"tenant_id" uuid,
	"user_account_id" text,
	"kind" text,
	"wanted" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_preferences_pkey" PRIMARY KEY("tenant_id","user_account_id","kind"),
	CONSTRAINT "email_preferences_kind_check" CHECK ("kind" in ('situation_escalation'))
);
--> statement-breakpoint
CREATE TABLE "communication"."email_requirements" (
	"tenant_id" uuid,
	"kind" text,
	"required_from" text,
	"set_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_requirements_pkey" PRIMARY KEY("tenant_id","kind"),
	CONSTRAINT "email_requirements_kind_check" CHECK ("kind" in ('situation_escalation')),
	CONSTRAINT "email_requirements_severity_check" CHECK ("required_from" in ('low', 'medium', 'high'))
);
--> statement-breakpoint
ALTER TABLE "communication"."email_preferences" ADD CONSTRAINT "email_preferences_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id");--> statement-breakpoint
ALTER TABLE "communication"."email_requirements" ADD CONSTRAINT "email_requirements_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id");