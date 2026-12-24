-- owners: custom_fields
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a custom field may name documents of a type its owner released, and a choice option gets
--   a code, a label, and a retired flag (ADR-0176). Existing options keep today's text as both code
--   and label, so no stored
--   value changes. The values of choice, reference, and boolean fields are indexed for owner lists.

ALTER TYPE "custom_fields"."custom_field_kind" ADD VALUE 'reference';--> statement-breakpoint
ALTER TABLE "custom_fields"."custom_field_definitions" ADD COLUMN "reference_target" text;--> statement-breakpoint
ALTER TABLE "custom_fields"."custom_field_definitions" ADD COLUMN "many" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_fields"."custom_field_values" ADD COLUMN "filterable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "custom_field_values_filter_idx" ON "custom_fields"."custom_field_values" ("tenant_id","document_type","key","value") WHERE "filterable";--> statement-breakpoint
ALTER TABLE "custom_fields"."custom_field_definitions" ADD CONSTRAINT "custom_field_definitions_reference_check" CHECK (("kind"::text = 'reference') = ("reference_target" is not null)
        and (not "many" or "reference_target" is not null));--> statement-breakpoint
UPDATE "custom_fields"."custom_field_definitions"
SET "choices" = (
	SELECT jsonb_agg(jsonb_build_object('code', "option", 'label', "option", 'retired', false) ORDER BY "position")
	FROM jsonb_array_elements_text("choices") WITH ORDINALITY AS "listed" ("option", "position")
)
WHERE "choices" IS NOT NULL;--> statement-breakpoint
UPDATE "custom_fields"."custom_field_values" AS "value"
SET "filterable" = true
FROM "custom_fields"."custom_field_definitions" AS "field"
WHERE "field"."tenant_id" = "value"."tenant_id"
	AND "field"."document_type" = "value"."document_type"
	AND "field"."key" = "value"."key"
	AND "field"."kind" IN ('choice', 'boolean');
