-- owners: accounting, approvals, billing, communication, inventory, process, procurement, sales, settlement
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4 (custom)
-- rationale: row triggers protect these tables from DELETE, but TRUNCATE does not fire them. Functions
-- that refuse every change are reused; those that read the old row cannot run for a statement.

CREATE TRIGGER imported_artifacts_no_truncate_trigger
BEFORE TRUNCATE ON billing.imported_artifacts
FOR EACH STATEMENT EXECUTE FUNCTION billing.protect_imported_artifact();
--> statement-breakpoint
CREATE TRIGGER invoices_no_truncate_trigger
BEFORE TRUNCATE ON billing.invoices
FOR EACH STATEMENT EXECUTE FUNCTION billing.protect_posted_documents();
--> statement-breakpoint
CREATE TRIGGER invoice_lines_no_truncate_trigger
BEFORE TRUNCATE ON billing.invoice_lines
FOR EACH STATEMENT EXECUTE FUNCTION billing.protect_posted_documents();
--> statement-breakpoint
CREATE TRIGGER invoice_settlements_no_truncate_trigger
BEFORE TRUNCATE ON billing.invoice_settlements
FOR EACH STATEMENT EXECUTE FUNCTION billing.protect_posted_documents();
--> statement-breakpoint
CREATE TRIGGER delivery_attempts_no_truncate_trigger
BEFORE TRUNCATE ON communication.delivery_attempts
FOR EACH STATEMENT EXECUTE FUNCTION communication.refuse_attempt_change();
--> statement-breakpoint
CREATE TRIGGER movements_no_truncate_trigger
BEFORE TRUNCATE ON inventory.movements
FOR EACH STATEMENT EXECUTE FUNCTION inventory.protect_movement_history();
--> statement-breakpoint
CREATE TRIGGER valuation_entries_no_truncate_trigger
BEFORE TRUNCATE ON inventory.valuation_entries
FOR EACH STATEMENT EXECUTE FUNCTION inventory.protect_valuation_entries();
--> statement-breakpoint
CREATE TRIGGER releases_no_truncate_trigger
BEFORE TRUNCATE ON process.releases
FOR EACH STATEMENT EXECUTE FUNCTION process.reject_release_mutation();
--> statement-breakpoint
CREATE TRIGGER deployments_no_truncate_trigger
BEFORE TRUNCATE ON process.deployments
FOR EACH STATEMENT EXECUTE FUNCTION process.reject_release_mutation();
--> statement-breakpoint
CREATE TRIGGER release_audits_no_truncate_trigger
BEFORE TRUNCATE ON process.release_audits
FOR EACH STATEMENT EXECUTE FUNCTION process.reject_release_mutation();
--> statement-breakpoint
CREATE TRIGGER purchase_receipts_no_truncate_trigger
BEFORE TRUNCATE ON procurement.purchase_receipts
FOR EACH STATEMENT EXECUTE FUNCTION procurement.protect_purchase_receipt_facts();
--> statement-breakpoint
CREATE TRIGGER purchase_receipt_lines_no_truncate_trigger
BEFORE TRUNCATE ON procurement.purchase_receipt_lines
FOR EACH STATEMENT EXECUTE FUNCTION procurement.protect_purchase_receipt_facts();
--> statement-breakpoint
CREATE TRIGGER payments_no_truncate_trigger
BEFORE TRUNCATE ON settlement.payments
FOR EACH STATEMENT EXECUTE FUNCTION settlement.protect_posted_payments();
--> statement-breakpoint
CREATE TRIGGER payment_allocations_no_truncate_trigger
BEFORE TRUNCATE ON settlement.payment_allocations
FOR EACH STATEMENT EXECUTE FUNCTION settlement.protect_posted_payments();
--> statement-breakpoint
CREATE TRIGGER bank_statements_no_truncate_trigger
BEFORE TRUNCATE ON settlement.bank_statements
FOR EACH STATEMENT EXECUTE FUNCTION settlement.protect_bank_evidence();
--> statement-breakpoint
CREATE TRIGGER bank_statement_lines_no_truncate_trigger
BEFORE TRUNCATE ON settlement.bank_statement_lines
FOR EACH STATEMENT EXECUTE FUNCTION settlement.protect_bank_evidence();
--> statement-breakpoint
CREATE TRIGGER bank_line_matches_no_truncate_trigger
BEFORE TRUNCATE ON settlement.bank_line_matches
FOR EACH STATEMENT EXECUTE FUNCTION settlement.protect_bank_evidence();
--> statement-breakpoint
CREATE FUNCTION accounting.refuse_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = TG_TABLE_NAME || '_no_truncate',
    MESSAGE = format('%I.%I holds protected facts and cannot be truncated', TG_TABLE_SCHEMA, TG_TABLE_NAME);
END;
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_no_truncate_trigger
BEFORE TRUNCATE ON accounting.journal_entries
FOR EACH STATEMENT EXECUTE FUNCTION accounting.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER journal_lines_no_truncate_trigger
BEFORE TRUNCATE ON accounting.journal_lines
FOR EACH STATEMENT EXECUTE FUNCTION accounting.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER financial_verification_artifacts_no_truncate_trigger
BEFORE TRUNCATE ON accounting.financial_verification_artifacts
FOR EACH STATEMENT EXECUTE FUNCTION accounting.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER financial_reconciliation_checkpoints_no_truncate_trigger
BEFORE TRUNCATE ON accounting.financial_reconciliation_checkpoints
FOR EACH STATEMENT EXECUTE FUNCTION accounting.refuse_truncate();
--> statement-breakpoint
CREATE FUNCTION approvals.refuse_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = TG_TABLE_NAME || '_no_truncate',
    MESSAGE = format('%I.%I holds protected facts and cannot be truncated', TG_TABLE_SCHEMA, TG_TABLE_NAME);
END;
$$;
--> statement-breakpoint
CREATE TRIGGER approval_delegations_no_truncate_trigger
BEFORE TRUNCATE ON approvals.approval_delegations
FOR EACH STATEMENT EXECUTE FUNCTION approvals.refuse_truncate();
--> statement-breakpoint
CREATE FUNCTION inventory.refuse_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = TG_TABLE_NAME || '_no_truncate',
    MESSAGE = format('%I.%I holds protected facts and cannot be truncated', TG_TABLE_SCHEMA, TG_TABLE_NAME);
END;
$$;
--> statement-breakpoint
CREATE TRIGGER reservations_no_truncate_trigger
BEFORE TRUNCATE ON inventory.reservations
FOR EACH STATEMENT EXECUTE FUNCTION inventory.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER stock_transfer_lines_no_truncate_trigger
BEFORE TRUNCATE ON inventory.stock_transfer_lines
FOR EACH STATEMENT EXECUTE FUNCTION inventory.refuse_truncate();
--> statement-breakpoint
CREATE FUNCTION procurement.refuse_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = TG_TABLE_NAME || '_no_truncate',
    MESSAGE = format('%I.%I holds protected facts and cannot be truncated', TG_TABLE_SCHEMA, TG_TABLE_NAME);
END;
$$;
--> statement-breakpoint
CREATE TRIGGER purchase_orders_no_truncate_trigger
BEFORE TRUNCATE ON procurement.purchase_orders
FOR EACH STATEMENT EXECUTE FUNCTION procurement.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER purchase_order_lines_no_truncate_trigger
BEFORE TRUNCATE ON procurement.purchase_order_lines
FOR EACH STATEMENT EXECUTE FUNCTION procurement.refuse_truncate();
--> statement-breakpoint
CREATE FUNCTION sales.refuse_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    CONSTRAINT = TG_TABLE_NAME || '_no_truncate',
    MESSAGE = format('%I.%I holds protected facts and cannot be truncated', TG_TABLE_SCHEMA, TG_TABLE_NAME);
END;
$$;
--> statement-breakpoint
CREATE TRIGGER orders_no_truncate_trigger
BEFORE TRUNCATE ON sales.orders
FOR EACH STATEMENT EXECUTE FUNCTION sales.refuse_truncate();
--> statement-breakpoint
CREATE TRIGGER order_lines_no_truncate_trigger
BEFORE TRUNCATE ON sales.order_lines
FOR EACH STATEMENT EXECUTE FUNCTION sales.refuse_truncate();
