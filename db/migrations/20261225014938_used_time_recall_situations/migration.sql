-- owners: situations
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0233 adds a situation for included time that is nearly used and one for a recall without news

ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (("type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'ticket_response_deadline', 'ticket_resolution_deadline', 'payee_account_unconfirmed', 'delivery_difference', 'return_waiting', 'payment_promise_broken', 'delivery_late', 'arrival_late', 'lot_date_near', 'allowance_used', 'recall_quiet') and "legal_entity_id" is not null) or
      ("type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered', 'access_request_waiting') and "legal_entity_id" is null));