-- owners: identity, approvals
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a membership may name its manager, and an approval step may name a resolver that
--   narrows who decides it (ADR-0174). A policy with a resolver waits as a draft until it was
--   simulated. Existing policies and requests have no resolver, so they work as before.

CREATE TABLE "approvals"."approval_policy_activations" (
	"tenant_id" uuid,
	"draft_id" uuid,
	"simulation_id" uuid NOT NULL,
	"activated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_policy_activations_pkey" PRIMARY KEY("tenant_id","draft_id")
);
--> statement-breakpoint
CREATE TABLE "approvals"."approval_policy_drafts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"subject_type" text NOT NULL,
	"steps" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" text,
	CONSTRAINT "approval_policy_drafts_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "approval_policy_drafts_close_check" CHECK (("closed_at" is null) = ("closed_by" is null))
);
--> statement-breakpoint
CREATE TABLE "approvals"."approval_policy_simulations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"requests" integer NOT NULL,
	"steps" jsonb NOT NULL,
	"simulated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_policy_simulations_draft_id_key" UNIQUE("tenant_id","draft_id","id"),
	CONSTRAINT "approval_policy_simulations_requests_check" CHECK ("requests" >= 0)
);
--> statement-breakpoint
CREATE TABLE "approvals"."approval_step_resolutions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"step_number" integer NOT NULL,
	"resolver" text NOT NULL,
	"members" text[] NOT NULL,
	"resolved_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity"."membership_managers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"user_account_id" uuid NOT NULL,
	"manager_id" uuid NOT NULL,
	"set_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	CONSTRAINT "membership_managers_not_self_check" CHECK ("manager_id" <> "user_account_id"),
	CONSTRAINT "membership_managers_end_check" CHECK (("ended_at" is null) = ("ended_by" is null))
);
--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_steps" ADD COLUMN "resolver" text;--> statement-breakpoint
ALTER TABLE "approvals"."approval_request_steps" ADD COLUMN "resolver" text;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_policy_drafts_open_key" ON "approvals"."approval_policy_drafts" ("tenant_id","subject_type") WHERE "closed_at" is null;--> statement-breakpoint
CREATE INDEX "approval_step_resolutions_step_idx" ON "approvals"."approval_step_resolutions" ("tenant_id","request_id","step_number");--> statement-breakpoint
CREATE UNIQUE INDEX "membership_managers_current_key" ON "identity"."membership_managers" ("tenant_id","user_account_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "membership_managers_manager_idx" ON "identity"."membership_managers" ("manager_id","tenant_id");--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_activations" ADD CONSTRAINT "approval_policy_activations_simulation_fkey" FOREIGN KEY ("tenant_id","draft_id","simulation_id") REFERENCES "approvals"."approval_policy_simulations"("tenant_id","draft_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_drafts" ADD CONSTRAINT "approval_policy_drafts_policy_fkey" FOREIGN KEY ("tenant_id","subject_type") REFERENCES "approvals"."approval_policies"("tenant_id","subject_type") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "approvals"."approval_policy_simulations" ADD CONSTRAINT "approval_policy_simulations_draft_fkey" FOREIGN KEY ("tenant_id","draft_id") REFERENCES "approvals"."approval_policy_drafts"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "approvals"."approval_step_resolutions" ADD CONSTRAINT "approval_step_resolutions_step_fkey" FOREIGN KEY ("tenant_id","request_id","step_number") REFERENCES "approvals"."approval_request_steps"("tenant_id","request_id","step_number") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."membership_managers" ADD CONSTRAINT "membership_managers_member_fkey" FOREIGN KEY ("user_account_id","tenant_id") REFERENCES "authorization"."tenant_memberships"("user_account_id","tenant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."membership_managers" ADD CONSTRAINT "membership_managers_manager_fkey" FOREIGN KEY ("manager_id","tenant_id") REFERENCES "authorization"."tenant_memberships"("user_account_id","tenant_id") ON DELETE CASCADE;
