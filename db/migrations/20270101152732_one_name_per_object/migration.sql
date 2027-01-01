-- owners: billing, inventory, messaging, situations
-- reviewed: 2027-01-01
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: One name per kind of thing, and what was stored under an older name follows (ADR-0313). A page description is never changed once it is made, so the check counts from the next one.
ALTER TABLE "billing"."invoice_render_inputs" DROP CONSTRAINT "invoice_render_inputs_ast_check", ADD CONSTRAINT "invoice_render_inputs_ast_check" CHECK ((jsonb_typeof("ast") = 'object' and
      "ast"->>'astId' = "ast_id"::text and
      "ast"->>'snapshotId' = "id"::text and
      "ast"->>'checksum' = "ast_checksum" and
      "ast"->>'documentType' = 'billing.customer_invoice') is true) NOT VALID;--> statement-breakpoint
UPDATE messaging.event_outbox SET aggregate_type = CASE aggregate_type
	WHEN 'sales_order' THEN 'sales.order'
	WHEN 'situation' THEN 'situations.situation'
	WHEN 'customer_invoice' THEN 'billing.customer_invoice'
	WHEN 'financial_operation' THEN 'accounting.financial_operation'
	WHEN 'journal_entry' THEN 'accounting.journal'
	WHEN 'stock_correction' THEN 'inventory.stock_correction'
END
WHERE aggregate_type IN ('sales_order', 'situation', 'customer_invoice', 'financial_operation', 'journal_entry', 'stock_correction');--> statement-breakpoint
UPDATE situations.situations
SET subject_type = CASE type WHEN 'bill_mismatch' THEN 'billing.supplier_bill' ELSE 'billing.customer_invoice' END
WHERE subject_type = 'billing.document';--> statement-breakpoint
UPDATE situations.follows AS followed
SET subject_type = 'billing.' || document.kind::text
FROM billing.invoices AS document
WHERE followed.subject_type = 'billing.document'
	AND document.tenant_id = followed.tenant_id
	AND document.id = followed.subject_id;--> statement-breakpoint
UPDATE inventory.serial_units SET issued_source_type = 'inventory.movement'
WHERE issued_source_type = 'inventory.adjustment';
