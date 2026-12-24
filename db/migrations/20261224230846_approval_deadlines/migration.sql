-- owners: approvals, situations
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: A deadline per approval step and the flow of a situation (ADR-0218). Steps that wait today get two days from when their turn came.

ALTER TABLE "approvals"."approval_policy_steps" ADD COLUMN "within_days" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals"."approval_request_steps" ADD COLUMN "within_days" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals"."approval_request_steps" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "situations"."situations" ADD COLUMN "flow" text;--> statement-breakpoint
UPDATE "situations"."situations" s SET "flow" = CASE
	WHEN s."type" IN ('receivable_overdue', 'delivery_difference', 'return_waiting', 'payment_promise_broken') THEN 'order_to_cash'
	WHEN s."type" IN ('ticket_response_deadline', 'ticket_resolution_deadline') THEN 'service'
	WHEN s."type" IN ('duty_exception_ending', 'access_review_due', 'access_review_unanswered') THEN 'access'
	WHEN s."type" = 'approval_waiting' AND EXISTS (
		SELECT 1 FROM "approvals"."approval_requests" r
		WHERE r."tenant_id" = s."tenant_id" AND r."id" = s."subject_id" AND r."subject_type" LIKE 'sales.%'
	) THEN 'order_to_cash'
	ELSE 'procure_to_pay'
END;--> statement-breakpoint
ALTER TABLE "situations"."situations" ALTER COLUMN "flow" SET NOT NULL;--> statement-breakpoint
UPDATE "approvals"."approval_request_steps" t
SET "due_at" = coalesce((
	SELECT max(d."decided_at") FROM "approvals"."approval_request_steps" d
	WHERE d."tenant_id" = t."tenant_id" AND d."request_id" = t."request_id" AND d."step_number" < t."step_number"
), t."created_at") + interval '2 days'
WHERE t."status" = 'pending' AND NOT EXISTS (
	SELECT 1 FROM "approvals"."approval_request_steps" e
	WHERE e."tenant_id" = t."tenant_id" AND e."request_id" = t."request_id"
		AND e."step_number" < t."step_number" AND e."status" = 'pending'
);--> statement-breakpoint
CREATE INDEX "approval_request_steps_due_idx" ON "approvals"."approval_request_steps" ("tenant_id","due_at") WHERE "decided_at" is null;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_steps" ADD CONSTRAINT "approval_policy_steps_within_days_check" CHECK ("within_days" between 1 and 60);--> statement-breakpoint
ALTER TABLE "approvals"."approval_request_steps" ADD CONSTRAINT "approval_request_steps_within_days_check" CHECK ("within_days" between 1 and 60);--> statement-breakpoint
ALTER TABLE "situations"."situations" ADD CONSTRAINT "situations_flow_check" CHECK ("flow" in ('order_to_cash', 'procure_to_pay', 'service', 'access'));