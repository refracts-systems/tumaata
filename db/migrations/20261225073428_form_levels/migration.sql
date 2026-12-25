-- owners: document_templates
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0237 gives a form a level, simple or advanced, read from its draft, and records which
--   simple form an advanced one took its skeleton from. Every form so far is advanced.

ALTER TABLE "document_templates"."templates" ADD COLUMN "level" text GENERATED ALWAYS AS (case when draft ? 'simple' then 'simple' else 'advanced' end) STORED;--> statement-breakpoint
ALTER TABLE "document_templates"."templates" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "document_templates"."templates" ADD COLUMN "origin_revision" integer;--> statement-breakpoint
ALTER TABLE "document_templates"."templates" ADD CONSTRAINT "document_templates_origin_fkey" FOREIGN KEY ("tenant_id","document_type","origin_id") REFERENCES "document_templates"."templates"("tenant_id","document_type","id");--> statement-breakpoint
ALTER TABLE "document_templates"."templates" ADD CONSTRAINT "document_templates_origin_check" CHECK (("origin_id" is null) = ("origin_revision" is null)
        and ("origin_id" is null or "level" = 'advanced'));
