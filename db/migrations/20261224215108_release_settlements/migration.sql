-- owners: billing
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0208: a cancelled source gives back what it settled with an opposite row under its own id; settlements stay immutable and the open amount stays total less their sum

ALTER TABLE "billing"."invoice_settlements" DROP CONSTRAINT "invoice_settlements_amount_check", ADD CONSTRAINT "invoice_settlements_amount_check" CHECK ("amount" <> 0 and ("amount" < 0) = ("source_type" like '%.release'));
ALTER TABLE "billing"."invoice_settlements" DROP CONSTRAINT "invoice_settlements_amount_check", ADD CONSTRAINT "invoice_settlements_amount_check" CHECK ("amount" <> 0 and ("amount" < 0) = ("source_type" like '%.release'));
