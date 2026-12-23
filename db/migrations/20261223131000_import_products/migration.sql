-- owners: onboarding
-- reviewed: 2026-12-23
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0115 stages products as a second object kind beside parties

ALTER TYPE "onboarding"."import_object_kind" ADD VALUE 'product';