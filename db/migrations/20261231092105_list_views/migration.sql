-- owner: list_views
-- reviewed: 2026-12-31
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a person and a company save named conditions and columns of a list, and a person pins up to four of them
-- above it (ADR-0288, decisions 6 to 9). The tables are new and empty.
CREATE SCHEMA "list_views";
--> statement-breakpoint
CREATE TABLE "list_views"."list_view_pins" (
	"tenant_id" uuid,
	"user_account_id" text,
	"list" text,
	"view_ids" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "list_view_pins_pkey" PRIMARY KEY("tenant_id","user_account_id","list"),
	CONSTRAINT "list_view_pins_view_ids_check" CHECK (jsonb_typeof("view_ids") = 'array' and jsonb_array_length("view_ids") <= 4)
);
--> statement-breakpoint
CREATE TABLE "list_views"."list_views" (
	"id" uuid,
	"tenant_id" uuid,
	"list" text NOT NULL,
	"name" text NOT NULL,
	"owner_id" text,
	"role_id" uuid,
	"conditions" jsonb NOT NULL,
	"columns" jsonb,
	"changed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "list_views_pkey" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "list_views_name_check" CHECK ("name" ~ '[^[:space:]]'),
	CONSTRAINT "list_views_role_check" CHECK ("role_id" is null or "owner_id" is null),
	CONSTRAINT "list_views_conditions_check" CHECK (jsonb_typeof("conditions") = 'array'),
	CONSTRAINT "list_views_columns_check" CHECK ("columns" is null or jsonb_typeof("columns") = 'array')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "list_views_name_key" ON "list_views"."list_views" ("tenant_id","list",coalesce("owner_id", ''),lower("name"));--> statement-breakpoint
ALTER TABLE "list_views"."list_view_pins" ADD CONSTRAINT "list_view_pins_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "list_views"."list_views" ADD CONSTRAINT "list_views_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "list_views"."list_views" ADD CONSTRAINT "list_views_role_fkey" FOREIGN KEY ("tenant_id","role_id") REFERENCES "authorization"."roles"("tenant_id","id");