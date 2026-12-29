-- owner: party
-- reviewed: 2026-12-29
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0271 gives a legal entity one color for its printed documents. Each change is a row, so a document
--   prints with the color its legal entity had when the document was issued.
CREATE TABLE "party"."legal_entity_document_colors" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"color" text,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legal_entity_document_colors_color_check" CHECK ("color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "legal_entity_document_colors_set_by_check" CHECK ("set_by" ~ '[^[:space:]]')
);
--> statement-breakpoint
CREATE INDEX "legal_entity_document_colors_latest_idx" ON "party"."legal_entity_document_colors" ("tenant_id","legal_entity_id","set_at");--> statement-breakpoint
ALTER TABLE "party"."legal_entity_document_colors" ADD CONSTRAINT "legal_entity_document_colors_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");