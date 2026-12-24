-- owners: sales, party, print_layouts
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: Sales records a customer's group, and Party the language and channel of a party's
--   documents, so that a print layout can be selected by group or language (ADR-0186).

CREATE TABLE "sales"."customer_groups" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_groups_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_groups_name_check" CHECK ("name" = btrim("name") and char_length("name") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "sales"."customers" ADD COLUMN "customer_group_id" uuid;--> statement-breakpoint
ALTER TABLE "party"."parties" ADD COLUMN "document_language" text;--> statement-breakpoint
ALTER TABLE "party"."parties" ADD COLUMN "send_channel" text;--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layouts" ADD COLUMN "rule_customer_group_id" uuid;--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layouts" ADD COLUMN "rule_language" text;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_groups_name_key" ON "sales"."customer_groups" ("tenant_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "print_layouts_customer_group_rule_key" ON "print_layouts"."print_layouts" ("tenant_id","legal_entity_id","document_type","rule_customer_group_id") WHERE "rule_kind" = 'customer_group' and "removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "print_layouts_party_language_rule_key" ON "print_layouts"."print_layouts" ("tenant_id","legal_entity_id","document_type","rule_language") WHERE "rule_kind" = 'party_language' and "removed_at" is null;--> statement-breakpoint
ALTER TABLE "sales"."customer_groups" ADD CONSTRAINT "customer_groups_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "auth"."tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sales"."customers" ADD CONSTRAINT "customers_customer_group_fkey" FOREIGN KEY ("tenant_id","customer_group_id") REFERENCES "sales"."customer_groups"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "party"."parties" ADD CONSTRAINT "parties_document_language_check" CHECK ("document_language" in ('id', 'en'));--> statement-breakpoint
ALTER TABLE "party"."parties" ADD CONSTRAINT "parties_send_channel_check" CHECK ("send_channel" in ('print', 'email', 'both'));--> statement-breakpoint
ALTER TABLE "print_layouts"."print_layouts" DROP CONSTRAINT "print_layouts_rule_check", ADD CONSTRAINT "print_layouts_rule_check" CHECK ("rule_kind" in ('default', 'customer', 'customer_group', 'party_language', 'when_printing')
        and ("rule_kind" = 'customer') = ("rule_party_id" is not null)
        and ("rule_kind" = 'customer_group') = ("rule_customer_group_id" is not null)
        and ("rule_kind" = 'party_language') = ("rule_language" is not null));
