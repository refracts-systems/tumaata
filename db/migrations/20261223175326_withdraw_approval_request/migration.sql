-- owners: approvals
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a requester may withdraw a pending approval request, and the subject may then be
--   submitted again (ADR-0174). One request per subject counts, so the unique key leaves withdrawn
--   ones out; existing requests keep their status. The checks compare the status as text because
--   PostgreSQL cannot use a new enum value in the transaction that adds it.

ALTER TYPE "approvals"."approval_status" ADD VALUE 'withdrawn';--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" DROP CONSTRAINT "approval_requests_subject_key";--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD COLUMN "withdrawn_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_requests_subject_key" ON "approvals"."approval_requests" ("tenant_id","subject_type","subject_id") WHERE "withdrawn_at" is null;--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD CONSTRAINT "approval_requests_withdrawn_check" CHECK (("status"::text = 'withdrawn') = ("withdrawn_at" is not null));--> statement-breakpoint
ALTER TABLE "approvals"."approval_request_steps" DROP CONSTRAINT "approval_request_steps_decision_check", ADD CONSTRAINT "approval_request_steps_decision_check" CHECK (("status"::text in ('pending', 'withdrawn') and "decided_by" is null and "on_behalf_of" is null and "decided_at" is null) or
      ("status"::text in ('approved', 'rejected') and "decided_by" is not null and "decided_at" is not null));--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" DROP CONSTRAINT "approval_requests_decision_check", ADD CONSTRAINT "approval_requests_decision_check" CHECK (("status"::text in ('pending', 'withdrawn') and "decided_by" is null and "decided_at" is null) or
      ("status"::text in ('approved', 'rejected') and "decided_by" is not null and "decided_at" is not null));