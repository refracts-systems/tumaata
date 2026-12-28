-- owner: billing
-- reviewed: 2026-12-28
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a supplier's invoice number stands on one bill (ADR-0259). Bills posted before keep what they have:
--   where two share a number, the earliest that is not credited in full holds it.

CREATE TABLE "billing"."supplier_references" (
	"tenant_id" uuid,
	"legal_entity_id" uuid,
	"party_id" uuid,
	"reference_key" text,
	"loose_key" text NOT NULL,
	"invoice_id" uuid NOT NULL,
	CONSTRAINT "supplier_references_pkey" PRIMARY KEY("tenant_id","legal_entity_id","party_id","reference_key"),
	CONSTRAINT "supplier_references_invoice_key" UNIQUE("tenant_id","invoice_id"),
	CONSTRAINT "supplier_references_key_check" CHECK ("reference_key" <> '' and "reference_key" !~ '[[:space:]]')
);
--> statement-breakpoint
CREATE INDEX "supplier_references_loose_key_idx" ON "billing"."supplier_references" ("tenant_id","legal_entity_id","party_id","loose_key");--> statement-breakpoint
ALTER TABLE "billing"."supplier_references" ADD CONSTRAINT "supplier_references_invoice_fkey" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "billing"."invoices"("tenant_id","id");--> statement-breakpoint
INSERT INTO "billing"."supplier_references" ("tenant_id", "legal_entity_id", "party_id", "reference_key", "loose_key", "invoice_id")
SELECT DISTINCT ON (bill.tenant_id, bill.legal_entity_id, bill.party_id, held.reference_key)
  bill.tenant_id, bill.legal_entity_id, bill.party_id, held.reference_key,
  coalesce(nullif(replace(regexp_replace(
    regexp_replace(held.reference_key, '[^[:alnum:]]+', ' ', 'g'), '(^|[^0-9])0+(?=[0-9])', '\1', 'g'
  ), ' ', ''), ''), held.reference_key),
  bill.id
FROM "billing"."invoices" bill
CROSS JOIN LATERAL (
  SELECT upper(regexp_replace(bill.supplier_reference, '[[:space:]]', '', 'g')) AS reference_key
) held
WHERE bill.kind = 'supplier_bill'
  AND held.reference_key <> ''
  AND bill.total > coalesce((
    SELECT sum(note.total) FROM "billing"."invoices" note
    WHERE note.tenant_id = bill.tenant_id AND note.credited_invoice_id = bill.id
  ), 0)
ORDER BY bill.tenant_id, bill.legal_entity_id, bill.party_id, held.reference_key, bill.created_at, bill.id;
