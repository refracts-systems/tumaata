-- owners: print_layouts
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a legal entity keeps several named print layouts for one document type, each selected by
--   one rule, with exactly one default (ADR-0175). The versions saved so far become the versions of
--   the default layout. Their settings, ids, and numbers do not change, so an issued invoice prints
--   the same; the immutability trigger is off only for this one statement.

CREATE TABLE "print_layouts"."print_layouts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"name" text NOT NULL,
	"rule_kind" text NOT NULL,
	"rule_party_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "print_layouts_scope_id_key" UNIQUE("tenant_id","legal_entity_id","document_type","id"),
	CONSTRAINT "print_layouts_name_check" CHECK ("name" ~ '[^[:space:]]'),
	CONSTRAINT "print_layouts_rule_check" CHECK (("rule_kind" in ('default', 'when_printing') and "rule_party_id" is null)
        or ("rule_kind" = 'customer' and "rule_party_id" is not null)),
	CONSTRAINT "print_layouts_default_kept_check" CHECK ("rule_kind" <> 'default' or "removed_at" is null),
	CONSTRAINT "print_layouts_document_type_check" CHECK ("document_type" ~ '^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$')
);
--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layout_versions" ADD COLUMN "layout_id" uuid;--> statement-breakpoint
INSERT INTO "print_layouts"."print_layouts" ("tenant_id", "legal_entity_id", "document_type", "name", "rule_kind", "created_by", "created_at")
SELECT DISTINCT ON ("tenant_id", "legal_entity_id", "document_type")
	"tenant_id", "legal_entity_id", "document_type", 'Standard', 'default', "created_by", "created_at"
FROM "print_layouts"."print_layout_versions"
ORDER BY "tenant_id", "legal_entity_id", "document_type", "version";--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layout_versions" DISABLE TRIGGER "print_layout_versions_immutable_trigger";--> statement-breakpoint
UPDATE "print_layouts"."print_layout_versions" AS "version"
SET "layout_id" = "layout"."id"
FROM "print_layouts"."print_layouts" AS "layout"
WHERE "layout"."tenant_id" = "version"."tenant_id"
	AND "layout"."legal_entity_id" = "version"."legal_entity_id"
	AND "layout"."document_type" = "version"."document_type";--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layout_versions" ENABLE TRIGGER "print_layout_versions_immutable_trigger";--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layout_versions" ALTER COLUMN "layout_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layout_versions" DROP CONSTRAINT "print_layout_versions_version_key";--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layout_versions" ADD CONSTRAINT "print_layout_versions_version_key" UNIQUE("tenant_id","legal_entity_id","document_type","layout_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "print_layouts_default_key" ON "print_layouts"."print_layouts" ("tenant_id","legal_entity_id","document_type") WHERE "rule_kind" = 'default' and "removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "print_layouts_customer_rule_key" ON "print_layouts"."print_layouts" ("tenant_id","legal_entity_id","document_type","rule_party_id") WHERE "rule_kind" = 'customer' and "removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "print_layouts_name_key" ON "print_layouts"."print_layouts" ("tenant_id","legal_entity_id","document_type",lower("name")) WHERE "removed_at" is null;--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layout_versions" ADD CONSTRAINT "print_layout_versions_layout_fkey" FOREIGN KEY ("tenant_id","legal_entity_id","document_type","layout_id") REFERENCES "print_layouts"."print_layouts"("tenant_id","legal_entity_id","document_type","id");--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layouts" ADD CONSTRAINT "print_layouts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id");