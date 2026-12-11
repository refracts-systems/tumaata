-- owners: print_layouts, billing
-- reviewed: 2026-12-11
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: store immutable print layout versions per tenant, legal entity, and released document
--   type, and record the version a customer invoice was issued with (ADR-0173). New schema and a
--   nullable column; earlier invoices keep no version and print with the built-in sheet.

CREATE SCHEMA "print_layouts";
--> statement-breakpoint
CREATE TABLE "print_layouts"."print_layout_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"version" integer NOT NULL,
	"settings" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "print_layout_versions_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "print_layout_versions_legal_entity_id_key" UNIQUE("tenant_id","legal_entity_id","id"),
	CONSTRAINT "print_layout_versions_version_key" UNIQUE("tenant_id","legal_entity_id","document_type","version"),
	CONSTRAINT "print_layout_versions_version_check" CHECK ("version" > 0),
	CONSTRAINT "print_layout_versions_document_type_check" CHECK ("document_type" ~ '^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$'),
	CONSTRAINT "print_layout_versions_settings_check" CHECK (jsonb_typeof("settings") = 'object')
);
--> statement-breakpoint
ALTER TABLE "billing"."invoices" ADD COLUMN "print_layout_version_id" uuid;--> statement-breakpoint
ALTER TABLE "billing"."invoices" ADD CONSTRAINT "invoices_print_layout_version_fkey" FOREIGN KEY ("tenant_id","legal_entity_id","print_layout_version_id") REFERENCES "print_layouts"."print_layout_versions"("tenant_id","legal_entity_id","id");--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layout_versions" ADD CONSTRAINT "print_layout_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id");--> statement-breakpoint
ALTER TABLE "billing"."invoices" ADD CONSTRAINT "invoices_print_layout_version_check" CHECK ("print_layout_version_id" is null or "kind" = 'customer_invoice');