-- owner: domain_model
-- reviewed: 2026-12-31
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: the Effect Cluster host of beta.88 records when it last wrote each row and indexes it (ADR-0291). The
-- table is empty, because no production path uses the host. With both in place the host runs no DDL.
ALTER TABLE "domain_model"."alchemy_domain_objects" ADD COLUMN "at" bigint;--> statement-breakpoint
CREATE INDEX "alchemy_domain_objects_at" ON "domain_model"."alchemy_domain_objects" ("at");