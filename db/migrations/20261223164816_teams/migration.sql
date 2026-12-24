-- owners: authorization
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a role can be given to a team instead of one member, and reaches whoever is in the team
--   (ADR-0171). Every existing grant keeps its member, so each has exactly one recipient.

CREATE TABLE "authorization"."team_memberships" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"user_account_id" uuid NOT NULL,
	"valid_to" date,
	"added_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" text,
	CONSTRAINT "team_memberships_not_self_check" CHECK ("added_by" <> "user_account_id"::text),
	CONSTRAINT "team_memberships_removal_check" CHECK (("removed_at" is null) = ("removed_by" is null))
);
--> statement-breakpoint
CREATE TABLE "authorization"."teams" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"owner" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" text,
	CONSTRAINT "teams_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "teams_name_check" CHECK ("name" ~ '\S'),
	CONSTRAINT "teams_removal_check" CHECK (("removed_at" is null) = ("removed_by" is null))
);
--> statement-breakpoint
ALTER TABLE "authorization"."role_grants" ADD COLUMN "team_id" uuid;--> statement-breakpoint
ALTER TABLE "authorization"."role_grants" ALTER COLUMN "user_account_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "role_grants_team_idx" ON "authorization"."role_grants" ("tenant_id","team_id") WHERE "revoked_at" is null;--> statement-breakpoint
CREATE INDEX "team_memberships_user_idx" ON "authorization"."team_memberships" ("tenant_id","user_account_id") WHERE "removed_at" is null;--> statement-breakpoint
CREATE INDEX "team_memberships_team_idx" ON "authorization"."team_memberships" ("tenant_id","team_id");--> statement-breakpoint
CREATE UNIQUE INDEX "teams_name_key" ON "authorization"."teams" ("tenant_id",lower("name")) WHERE "removed_at" is null;--> statement-breakpoint
ALTER TABLE "authorization"."role_grants" ADD CONSTRAINT "role_grants_team_fkey" FOREIGN KEY ("tenant_id","team_id") REFERENCES "authorization"."teams"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."team_memberships" ADD CONSTRAINT "team_memberships_team_fkey" FOREIGN KEY ("tenant_id","team_id") REFERENCES "authorization"."teams"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."team_memberships" ADD CONSTRAINT "team_memberships_tenant_membership_fkey" FOREIGN KEY ("user_account_id","tenant_id") REFERENCES "authorization"."tenant_memberships"("user_account_id","tenant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."teams" ADD CONSTRAINT "teams_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."role_grants" ADD CONSTRAINT "role_grants_recipient_check" CHECK (num_nonnulls("user_account_id", "team_id") = 1);
