-- owners: party, settlement, situations
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0199 decision 7 finds on the documents who entered a bank account and paid it, and lets a second person confirm the account

ALTER TABLE "party"."party_bank_accounts" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "party"."party_bank_accounts" ADD COLUMN "confirmed_by" text;--> statement-breakpoint
ALTER TABLE "party"."party_bank_accounts" ADD COLUMN "confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "settlement"."payments" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "party"."party_bank_accounts" ADD CONSTRAINT "party_bank_accounts_confirmation_check" CHECK (("confirmed_by" is null) = ("confirmed_at" is null) and "confirmed_by" <> "created_by");--> statement-breakpoint
ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (("type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'ticket_response_deadline', 'ticket_resolution_deadline', 'payee_account_unconfirmed') and "legal_entity_id" is not null) or
      ("type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered') and "legal_entity_id" is null));