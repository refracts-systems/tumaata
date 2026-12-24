-- owners: situations
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0202 lets a situation belong to the whole tenant, adds the types of access and tickets, and tells people when one gets worse

ALTER TABLE "situations"."situations" ALTER COLUMN "legal_entity_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "situations"."inbox" DROP CONSTRAINT "inbox_kind_check", ADD CONSTRAINT "inbox_kind_check" CHECK ("kind" in ('opened', 'raised', 'escalated', 'resolved'));--> statement-breakpoint
ALTER TABLE "situations"."situations" DROP CONSTRAINT "situations_type_check", ADD CONSTRAINT "situations_type_check" CHECK (("type" in ('receivable_overdue', 'bill_mismatch', 'approval_waiting', 'ticket_response_deadline', 'ticket_resolution_deadline') and "legal_entity_id" is not null) or
      ("type" in ('duty_exception_ending', 'access_review_due', 'access_review_unanswered') and "legal_entity_id" is null));