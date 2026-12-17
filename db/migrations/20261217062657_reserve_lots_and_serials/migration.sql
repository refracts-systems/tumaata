-- owners: inventory
-- reviewed: 2026-12-17
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: let a reservation of a tracked item hold named lots or serials (ADR-0140). Adds a
--   reserved quantity per lot balance, the reservation holding a serial, and the identity a
--   reservation named. All default to nothing held, so existing rows need no backfill.
ALTER TABLE "inventory"."lot_balances" ADD COLUMN "reserved" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory"."reservations" ADD COLUMN "identity" jsonb;--> statement-breakpoint
ALTER TABLE "inventory"."serial_units" ADD COLUMN "reservation_id" uuid;--> statement-breakpoint
ALTER TABLE "inventory"."reservations" ADD CONSTRAINT "reservations_tenant_id_id_key" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "inventory"."serial_units" ADD CONSTRAINT "serial_units_reservation_fkey" FOREIGN KEY ("tenant_id","reservation_id") REFERENCES "inventory"."reservations"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "inventory"."lot_balances" ADD CONSTRAINT "lot_balances_reserved_check" CHECK ("reserved" >= 0 and "reserved" <= "on_hand");--> statement-breakpoint
ALTER TABLE "inventory"."reservations" ADD CONSTRAINT "reservations_identity_check" CHECK ("identity" is null or jsonb_typeof("identity") = 'object');--> statement-breakpoint
ALTER TABLE "inventory"."serial_units" ADD CONSTRAINT "serial_units_reservation_check" CHECK ("reservation_id" is null or "status" = 'in_stock');
