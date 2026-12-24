-- owners: settlement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0215 keeps the balances that a bank states for a statement; stored statements have none

ALTER TABLE "settlement"."bank_statements" ADD COLUMN "period_from" date;--> statement-breakpoint
ALTER TABLE "settlement"."bank_statements" ADD COLUMN "period_to" date;--> statement-breakpoint
ALTER TABLE "settlement"."bank_statements" ADD COLUMN "opening_balance" numeric(24,2);--> statement-breakpoint
ALTER TABLE "settlement"."bank_statements" ADD COLUMN "closing_balance" numeric(24,2);--> statement-breakpoint
ALTER TABLE "settlement"."bank_statements" ADD CONSTRAINT "bank_statements_balances_check" CHECK (num_nulls("period_from", "period_to", "opening_balance", "closing_balance") in (0, 4)
        and "period_from" <= "period_to");