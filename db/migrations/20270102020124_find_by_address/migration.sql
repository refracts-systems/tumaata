-- owners: party, sales
-- reviewed: 2027-01-02
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0317: who writes from an address, and which customers that party is

CREATE INDEX "customers_party_idx" ON "sales"."customers" ("tenant_id","party_id") WHERE "party_id" is not null;--> statement-breakpoint
CREATE INDEX "party_contacts_email_idx" ON "party"."party_contacts" ("tenant_id","email") WHERE "email" is not null;