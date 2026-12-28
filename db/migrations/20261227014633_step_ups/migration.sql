-- owners: auth
-- reviewed: 2026-12-27
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: A strong sign-in shown with an access token opens sensitive actions for five minutes (ADR-0240).

CREATE TABLE "auth"."step_ups" (
	"token_hash" text PRIMARY KEY,
	"user_account_id" uuid NOT NULL,
	"authenticated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "step_ups_authenticated_at_idx" ON "auth"."step_ups" ("authenticated_at");--> statement-breakpoint
ALTER TABLE "auth"."step_ups" ADD CONSTRAINT "step_ups_user_account_id_fkey" FOREIGN KEY ("user_account_id") REFERENCES "identity"."user_accounts"("id") ON DELETE CASCADE;