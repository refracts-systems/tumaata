-- owners: authorization
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0199 lists the access of a tenant at one moment and keeps what its reviewers answered, and lets a role remember the template and version it was copied from

CREATE TABLE "authorization"."access_review_answers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"answer" text NOT NULL,
	"note" text,
	"answered_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_review_answers_answer_check" CHECK ("answer" in ('keep', 'remove', 'ask')),
	CONSTRAINT "access_review_answers_note_check" CHECK ("answer" <> 'ask' or coalesce("note", '') ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "authorization"."access_review_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"user_account_id" uuid NOT NULL,
	"reviewer_id" uuid,
	"role_grant_id" uuid,
	"team_membership_id" uuid,
	"capabilities" text[] NOT NULL,
	CONSTRAINT "access_review_items_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "access_review_items_source_check" CHECK (num_nonnulls("role_grant_id", "team_membership_id") <= 1),
	CONSTRAINT "access_review_items_not_self_check" CHECK ("reviewer_id" <> "user_account_id")
);
--> statement-breakpoint
CREATE TABLE "authorization"."access_reviews" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"due_on" date NOT NULL,
	"opened_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" text,
	CONSTRAINT "access_reviews_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "access_reviews_close_check" CHECK (("closed_at" is null) = ("closed_by" is null))
);
--> statement-breakpoint
ALTER TABLE "authorization"."access_policies" ADD COLUMN "review_months" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "authorization"."roles" ADD COLUMN "template_key" text;--> statement-breakpoint
ALTER TABLE "authorization"."roles" ADD COLUMN "template_version" integer;--> statement-breakpoint
CREATE INDEX "access_review_answers_item_idx" ON "authorization"."access_review_answers" ("tenant_id","item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "access_review_answers_final_key" ON "authorization"."access_review_answers" ("tenant_id","item_id") WHERE "answer" <> 'ask';--> statement-breakpoint
CREATE INDEX "access_review_items_review_idx" ON "authorization"."access_review_items" ("tenant_id","review_id");--> statement-breakpoint
CREATE INDEX "access_review_items_reviewer_idx" ON "authorization"."access_review_items" ("tenant_id","reviewer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "access_reviews_open_key" ON "authorization"."access_reviews" ("tenant_id") WHERE "closed_at" is null;--> statement-breakpoint
ALTER TABLE "authorization"."access_review_answers" ADD CONSTRAINT "access_review_answers_item_fkey" FOREIGN KEY ("tenant_id","item_id") REFERENCES "authorization"."access_review_items"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."access_review_items" ADD CONSTRAINT "access_review_items_review_fkey" FOREIGN KEY ("tenant_id","review_id") REFERENCES "authorization"."access_reviews"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."access_reviews" ADD CONSTRAINT "access_reviews_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "authorization"."access_policies" ADD CONSTRAINT "access_policies_review_months_check" CHECK ("review_months" between 1 and 12);--> statement-breakpoint
ALTER TABLE "authorization"."roles" ADD CONSTRAINT "roles_template_check" CHECK (("template_key" is null) = ("template_version" is null));