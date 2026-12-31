-- owner: billing
-- reviewed: 2026-12-31
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a line of a supplier bill that joins several orders names its order and has no delivery (ADR-0281). The check only
-- becomes wider, so every line that is recorded passes it.
ALTER TABLE "billing"."invoice_lines" DROP CONSTRAINT "invoice_lines_delivery_check", ADD CONSTRAINT "invoice_lines_delivery_check" CHECK ("delivery_id" is null or "order_id" is not null);