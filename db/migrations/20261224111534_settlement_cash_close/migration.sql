-- owners: accounting, settlement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0193 adds the cash drawer of a legal entity, the counts of its cash days, and a posting role for cash over and short

ALTER TYPE "accounting"."posting_role" ADD VALUE 'cash_over_short';--> statement-breakpoint
CREATE TABLE "settlement"."cash_closes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"day" date NOT NULL,
	"drawer_account_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"expected" numeric(24,2) NOT NULL,
	"counted" numeric(24,2) NOT NULL,
	"reason" text,
	"status" text DEFAULT 'counted' NOT NULL,
	"counted_by" text NOT NULL,
	"decided_by" text,
	"reopened_by" text,
	"decision_reason" text,
	"journal_entry_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_closes_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "cash_closes_difference_check" CHECK ("counted" >= 0 and ("counted" = "expected" or "reason" is not null)),
	CONSTRAINT "cash_closes_decision_check" CHECK (("decided_by" is null or "decided_by" <> "counted_by" or "status" = 'returned')
      and ("status" <> 'closed' or "counted" = "expected" or "decided_by" is not null)
      and ("status" not in ('returned', 'reopened') or "decision_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "settlement"."cash_drawers" (
	"tenant_id" uuid,
	"legal_entity_id" uuid,
	"drawer_account_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_drawers_pkey" PRIMARY KEY("tenant_id","legal_entity_id"),
	CONSTRAINT "cash_drawers_accounts_check" CHECK ("drawer_account_id" <> "bank_account_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "cash_closes_held_day_key" ON "settlement"."cash_closes" ("tenant_id","legal_entity_id","day") WHERE "status" in ('counted', 'closed');--> statement-breakpoint
ALTER TABLE "settlement"."cash_closes" ADD CONSTRAINT "cash_closes_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."cash_drawers" ADD CONSTRAINT "cash_drawers_legal_entity_fkey" FOREIGN KEY ("tenant_id","legal_entity_id") REFERENCES "party"."legal_entities"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."cash_drawers" ADD CONSTRAINT "cash_drawers_drawer_account_fkey" FOREIGN KEY ("tenant_id","drawer_account_id") REFERENCES "accounting"."accounts"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "settlement"."cash_drawers" ADD CONSTRAINT "cash_drawers_bank_account_fkey" FOREIGN KEY ("tenant_id","bank_account_id") REFERENCES "accounting"."accounts"("tenant_id","id");