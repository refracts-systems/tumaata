-- owner: authorization
-- reviewed: 2027-01-01
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: Outside applications that a tenant installed, and what each may do, apart from members and their grants (ADR-0311).
CREATE TABLE "authorization"."application_capabilities" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"capability" text NOT NULL,
	"legal_entity_id" uuid,
	"last_used_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_capabilities_key" UNIQUE NULLS NOT DISTINCT("tenant_id","application_id","capability","legal_entity_id")
);
--> statement-breakpoint
CREATE TABLE "authorization"."applications" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"installed_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" uuid,
	CONSTRAINT "applications_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "applications_name_check" CHECK ("name" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "applications_removal_check" CHECK (("removed_at" is null) = ("removed_by" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "applications_name_key" ON "authorization"."applications" ("tenant_id","name") WHERE "removed_at" is null;--> statement-breakpoint
ALTER TABLE "authorization"."application_capabilities" ADD CONSTRAINT "application_capabilities_application_fkey" FOREIGN KEY ("tenant_id","application_id") REFERENCES "authorization"."applications"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."applications" ADD CONSTRAINT "applications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;