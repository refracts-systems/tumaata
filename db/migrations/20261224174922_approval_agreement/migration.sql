-- owners: approvals, procurement, sales
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0195 lets a step need everyone its resolver names, and keeps who took part in a document from approving it

CREATE TABLE "approvals"."approval_step_agreements" (
	"tenant_id" uuid,
	"request_id" uuid,
	"step_number" integer,
	"member" text,
	"decided_by" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_step_agreements_pkey" PRIMARY KEY("tenant_id","request_id","step_number","member"),
	CONSTRAINT "approval_step_agreements_decider_key" UNIQUE("tenant_id","request_id","decided_by")
);
--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_steps" ADD COLUMN "agreement" text DEFAULT 'one' NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals"."approval_request_steps" ADD COLUMN "agreement" text DEFAULT 'one' NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD COLUMN "contributors" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "sales"."quotations" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "approvals"."approval_step_agreements" ADD CONSTRAINT "approval_step_agreements_step_fkey" FOREIGN KEY ("tenant_id","request_id","step_number") REFERENCES "approvals"."approval_request_steps"("tenant_id","request_id","step_number") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_steps" ADD CONSTRAINT "approval_policy_steps_agreement_check" CHECK ("agreement" = 'one' or ("agreement" = 'all' and "resolver" is not null));--> statement-breakpoint
ALTER TABLE "approvals"."approval_request_steps" ADD CONSTRAINT "approval_request_steps_agreement_check" CHECK ("agreement" = 'one' or ("agreement" = 'all' and "resolver" is not null));--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" DROP CONSTRAINT "approval_requests_separation_of_duties_check", ADD CONSTRAINT "approval_requests_separation_of_duties_check" CHECK ("decided_by" is null or ("decided_by" <> "requested_by" and
      "decided_by" <> all ("contributors")));