-- owners: approvals, procurement, sales
-- reviewed: 2026-12-31
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a draft quotation, order, or purchase order can be changed, and creating or changing one can be repeated
-- (ADR-0293). Each keeps how often it was written, a hash of the last write, and who changed it. A decided approval
-- request that the changed document has outgrown stops counting for it, so its subject can be submitted again.
ALTER TABLE "approvals"."approval_requests" ADD COLUMN "superseded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sales"."orders" ADD COLUMN "draft_revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales"."orders" ADD COLUMN "draft_hash" text;--> statement-breakpoint
ALTER TABLE "sales"."orders" ADD COLUMN "draft_changed_by" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD COLUMN "draft_revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD COLUMN "draft_hash" text;--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD COLUMN "draft_changed_by" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "sales"."quotations" ADD COLUMN "draft_revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales"."quotations" ADD COLUMN "draft_hash" text;--> statement-breakpoint
ALTER TABLE "sales"."quotations" ADD COLUMN "draft_changed_by" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
DROP INDEX "approvals"."approval_requests_subject_key";--> statement-breakpoint
CREATE UNIQUE INDEX "approval_requests_subject_key" ON "approvals"."approval_requests" ("tenant_id","subject_type","subject_id") WHERE "withdrawn_at" is null and "superseded_at" is null;--> statement-breakpoint
ALTER TABLE "approvals"."approval_requests" ADD CONSTRAINT "approval_requests_superseded_check" CHECK ("superseded_at" is null or "acted_on_at" is not null);--> statement-breakpoint
ALTER TABLE "sales"."orders" ADD CONSTRAINT "orders_draft_revision_check" CHECK ("draft_revision" >= 1);--> statement-breakpoint
ALTER TABLE "procurement"."purchase_orders" ADD CONSTRAINT "purchase_orders_draft_revision_check" CHECK ("draft_revision" >= 1);--> statement-breakpoint
ALTER TABLE "sales"."quotations" ADD CONSTRAINT "quotations_draft_revision_check" CHECK ("draft_revision" >= 1);