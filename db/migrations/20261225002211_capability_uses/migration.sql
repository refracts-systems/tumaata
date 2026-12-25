-- owners: authorization
-- reviewed: 2026-12-25
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: A reviewer has to know whether access is used at all (ADR-0225).

CREATE TABLE "authorization"."capability_uses" (
	"tenant_id" uuid,
	"user_account_id" uuid,
	"capability" text,
	"first_used_on" date NOT NULL,
	"last_used_on" date NOT NULL,
	CONSTRAINT "capability_uses_pkey" PRIMARY KEY("tenant_id","user_account_id","capability"),
	CONSTRAINT "capability_uses_days_check" CHECK ("last_used_on" >= "first_used_on")
);
--> statement-breakpoint
ALTER TABLE "authorization"."capability_uses" ADD CONSTRAINT "capability_uses_member_fkey" FOREIGN KEY ("user_account_id","tenant_id") REFERENCES "authorization"."tenant_memberships"("user_account_id","tenant_id") ON DELETE CASCADE;