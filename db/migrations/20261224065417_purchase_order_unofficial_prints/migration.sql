-- owner: procurement
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0188. An order confirmed before snapshots were kept prints as an unofficial copy from
--   current data; each copy is recorded with who made it and what it could not state.

CREATE TABLE "procurement"."purchase_order_unofficial_prints" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"printed_by" text NOT NULL,
	"not_recorded" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_order_unofficial_prints_printed_by_check" CHECK ("printed_by" ~ '[^[:space:]]')
);
--> statement-breakpoint
CREATE INDEX "purchase_order_unofficial_prints_order_idx" ON "procurement"."purchase_order_unofficial_prints" ("tenant_id","purchase_order_id");--> statement-breakpoint
ALTER TABLE "procurement"."purchase_order_unofficial_prints" ADD CONSTRAINT "purchase_order_unofficial_prints_order_fkey" FOREIGN KEY ("tenant_id","purchase_order_id") REFERENCES "procurement"."purchase_orders"("tenant_id","id");
