-- owners: document_templates, print_layouts, procurement
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0235 keeps form templates, their published versions, and their images; a print layout
--   may name a published version, and a purchase order records the layout it was confirmed with

CREATE SCHEMA "document_templates";
--> statement-breakpoint
CREATE TABLE "document_templates"."images" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"name" text NOT NULL,
	"label" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"content" bytea NOT NULL,
	"added_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_template_images_name_key" UNIQUE("tenant_id","document_type","name"),
	CONSTRAINT "document_template_images_name_check" CHECK ("name" ~ '^[0-9a-f]{64}[.](png|jpg)$'
        and left("name", 64) = encode(sha256("content"), 'hex')),
	CONSTRAINT "document_template_images_size_check" CHECK (octet_length("content") between 1 and 512000
        and "width" between 1 and 4000 and "height" between 1 and 4000)
);
--> statement-breakpoint
CREATE TABLE "document_templates"."template_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"template_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"published_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_template_versions_scope_id_key" UNIQUE("tenant_id","document_type","id"),
	CONSTRAINT "document_template_versions_version_key" UNIQUE("tenant_id","template_id","version"),
	CONSTRAINT "document_template_versions_version_check" CHECK ("version" > 0),
	CONSTRAINT "document_template_versions_content_check" CHECK (jsonb_typeof("content") = 'object')
);
--> statement-breakpoint
CREATE TABLE "document_templates"."templates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"name" text NOT NULL,
	"draft" jsonb NOT NULL,
	"revision" integer NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "document_templates_scope_id_key" UNIQUE("tenant_id","document_type","id"),
	CONSTRAINT "document_templates_name_check" CHECK ("name" ~ '[^[:space:]]'),
	CONSTRAINT "document_templates_revision_check" CHECK ("revision" > 0),
	CONSTRAINT "document_templates_draft_check" CHECK (jsonb_typeof("draft") = 'object'),
	CONSTRAINT "document_templates_document_type_check" CHECK ("document_type" ~ '^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$')
);
--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layout_versions" ADD COLUMN "form_version_id" uuid GENERATED ALWAYS AS ((settings ->> 'formVersionId')::uuid) STORED;--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD COLUMN "print_layout_version_id" uuid;--> statement-breakpoint
CREATE INDEX "document_template_images_recent_index" ON "document_templates"."images" ("tenant_id","document_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "document_templates_name_key" ON "document_templates"."templates" ("tenant_id","document_type",lower("name")) WHERE "archived_at" is null;--> statement-breakpoint
ALTER TABLE "document_templates"."images" ADD CONSTRAINT "document_template_images_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id");--> statement-breakpoint
ALTER TABLE "document_templates"."template_versions" ADD CONSTRAINT "document_template_versions_template_fkey" FOREIGN KEY ("tenant_id","document_type","template_id") REFERENCES "document_templates"."templates"("tenant_id","document_type","id");--> statement-breakpoint
ALTER TABLE "document_templates"."templates" ADD CONSTRAINT "document_templates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id");--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layout_versions" ADD CONSTRAINT "print_layout_versions_form_fkey" FOREIGN KEY ("tenant_id","document_type","form_version_id") REFERENCES "document_templates"."template_versions"("tenant_id","document_type","id");--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD CONSTRAINT "purchase_orders_print_layout_version_fkey" FOREIGN KEY ("tenant_id","legal_entity_id","print_layout_version_id") REFERENCES "print_layouts"."print_layout_versions"("tenant_id","legal_entity_id","id");--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD CONSTRAINT "purchase_orders_print_layout_version_check" CHECK ("print_layout_version_id" is null or "status" <> 'draft');
