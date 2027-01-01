-- owner: situations
-- reviewed: 2027-01-01
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: an extension brings its own kinds of situations (ADR-0310). The kinds of the core still say whether they
-- belong to a legal entity. Every existing row passes, because the kinds of the four extensions are well-formed names.
ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (case
        when "type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'payee_account_unconfirmed', 'delivery_difference', 'return_waiting', 'payment_promise_broken', 'delivery_late', 'arrival_late', 'lot_date_near') then "legal_entity_id" is not null
        when "type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered', 'access_request_waiting', 'emergency_access_asked', 'emergency_access_ended', 'emergency_sign_in', 'sign_in_failures', 'upkeep_due') then "legal_entity_id" is null
        else "type" ~ '^[a-z][a-z0-9_]{0,99}$'
      end);
