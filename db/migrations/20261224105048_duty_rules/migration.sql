-- owners: authorization
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0191 lets a tenant name duties that one person should not hold together

CREATE TABLE "authorization"."duty_rules" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"first_capability" text NOT NULL,
	"second_capability" text NOT NULL,
	"risk" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" text,
	CONSTRAINT "duty_rules_pair_check" CHECK ("first_capability" <> "second_capability"),
	CONSTRAINT "duty_rules_risk_check" CHECK ("risk" ~ '\S'),
	CONSTRAINT "duty_rules_removal_check" CHECK (("removed_at" is null) = ("removed_by" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "duty_rules_pair_key" ON "authorization"."duty_rules" ("tenant_id","first_capability","second_capability") WHERE "removed_at" is null;--> statement-breakpoint
ALTER TABLE "authorization"."duty_rules" ADD CONSTRAINT "duty_rules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;