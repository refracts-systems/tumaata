-- owners: authorization
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a tenant bundles capabilities into roles and gives a role to a member, with a reason and an
--   optional last day (ADR-0170). Direct capability grants stay as they are.

CREATE TABLE "authorization"."role_capabilities" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"capability" text NOT NULL,
	"added_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" text,
	CONSTRAINT "role_capabilities_removal_check" CHECK (("removed_at" is null) = ("removed_by" is null))
);
--> statement-breakpoint
CREATE TABLE "authorization"."role_grants" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"user_account_id" uuid NOT NULL,
	"valid_to" date,
	"reason" text NOT NULL,
	"granted_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	CONSTRAINT "role_grants_reason_check" CHECK ("reason" ~ '\S'),
	CONSTRAINT "role_grants_not_self_check" CHECK ("granted_by" <> "user_account_id"::text),
	CONSTRAINT "role_grants_revocation_check" CHECK (("revoked_at" is null) = ("revoked_by" is null))
);
--> statement-breakpoint
CREATE TABLE "authorization"."roles" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" text,
	CONSTRAINT "roles_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "roles_name_check" CHECK ("name" ~ '\S'),
	CONSTRAINT "roles_removal_check" CHECK (("removed_at" is null) = ("removed_by" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "role_capabilities_key" ON "authorization"."role_capabilities" ("tenant_id","role_id","capability") WHERE "removed_at" is null;--> statement-breakpoint
CREATE INDEX "role_grants_user_idx" ON "authorization"."role_grants" ("tenant_id","user_account_id") WHERE "revoked_at" is null;--> statement-breakpoint
CREATE INDEX "role_grants_role_idx" ON "authorization"."role_grants" ("tenant_id","role_id");--> statement-breakpoint
CREATE UNIQUE INDEX "roles_name_key" ON "authorization"."roles" ("tenant_id",lower("name")) WHERE "removed_at" is null;--> statement-breakpoint
ALTER TABLE "authorization"."role_capabilities" ADD CONSTRAINT "role_capabilities_role_fkey" FOREIGN KEY ("tenant_id","role_id") REFERENCES "authorization"."roles"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."role_grants" ADD CONSTRAINT "role_grants_role_fkey" FOREIGN KEY ("tenant_id","role_id") REFERENCES "authorization"."roles"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."role_grants" ADD CONSTRAINT "role_grants_tenant_membership_fkey" FOREIGN KEY ("user_account_id","tenant_id") REFERENCES "authorization"."tenant_memberships"("user_account_id","tenant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."roles" ADD CONSTRAINT "roles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;