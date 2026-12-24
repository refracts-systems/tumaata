-- owners: quality
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0219: what the items of a product category ask when they have no rule of their own

CREATE TABLE "quality"."category_inspection_rules" (
	"tenant_id" uuid,
	"category" text,
	"on_receipt" boolean NOT NULL,
	"second_release" boolean NOT NULL,
	"characteristics" jsonb NOT NULL,
	"sampling" jsonb,
	"supplier_levels" jsonb,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "category_inspection_rules_pkey" PRIMARY KEY("tenant_id","category"),
	CONSTRAINT "category_inspection_rules_characteristics_check" CHECK (jsonb_typeof("characteristics") = 'array'),
	CONSTRAINT "category_inspection_rules_sampling_check" CHECK (jsonb_typeof("sampling") = 'array'),
	CONSTRAINT "category_inspection_rules_supplier_levels_check" CHECK (jsonb_typeof("supplier_levels") = 'object')
);
