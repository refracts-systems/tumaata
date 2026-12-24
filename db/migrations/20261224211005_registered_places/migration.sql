-- owners: party
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: ADR-0205 records a place of business with the number an authority gave it, for our branches and for customers and suppliers

CREATE TABLE "party"."registered_places" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"scheme" text NOT NULL,
	"value" text NOT NULL,
	"name" text NOT NULL,
	"valid_from" date NOT NULL,
	"valid_until" date,
	"recorded_by" text NOT NULL,
	"ended_by" text,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "registered_places_tenant_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "registered_places_number_key" UNIQUE("tenant_id","scheme","value"),
	CONSTRAINT "registered_places_text_check" CHECK ("scheme" ~ '^[A-Z][A-Z0-9_-]*$' and "value" ~ '^\S(.*\S)?$' and "name" ~ '\S' and "recorded_by" ~ '\S'),
	CONSTRAINT "registered_places_end_check" CHECK (("valid_until" is null) = ("ended_by" is null) and ("valid_until" is null) = ("ended_at" is null) and "valid_until" >= "valid_from")
);
--> statement-breakpoint
ALTER TABLE "party"."branches" ADD COLUMN "place_id" uuid;--> statement-breakpoint
CREATE INDEX "branches_place_idx" ON "party"."branches" ("tenant_id","place_id");--> statement-breakpoint
CREATE INDEX "registered_places_party_idx" ON "party"."registered_places" ("tenant_id","party_id");--> statement-breakpoint
ALTER TABLE "party"."branches" ADD CONSTRAINT "branches_place_fkey" FOREIGN KEY ("tenant_id","place_id") REFERENCES "party"."registered_places"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "party"."registered_places" ADD CONSTRAINT "registered_places_party_fkey" FOREIGN KEY ("tenant_id","party_id") REFERENCES "party"."parties"("tenant_id","id");--> statement-breakpoint
CREATE FUNCTION party.keep_registered_place() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'UPDATE' AND old.valid_until IS NULL AND new.valid_until IS NOT NULL
    AND to_jsonb(new) - '{valid_until,ended_by,ended_at}'::text[]
      = to_jsonb(old) - '{valid_until,ended_by,ended_at}'::text[] THEN
    RETURN new;
  END IF;

  RAISE EXCEPTION 'a registered place only ever gets its end'
    USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = 'registered_places_immutable';
END;
$$;--> statement-breakpoint
CREATE TRIGGER registered_places_immutable_trigger
BEFORE UPDATE OR DELETE ON party.registered_places
FOR EACH ROW EXECUTE FUNCTION party.keep_registered_place();--> statement-breakpoint
CREATE TRIGGER registered_places_truncate_trigger
BEFORE TRUNCATE ON party.registered_places
FOR EACH STATEMENT EXECUTE FUNCTION party.keep_registered_place();--> statement-breakpoint
CREATE FUNCTION party.require_own_place() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF new.place_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM party.registered_places place
    JOIN party.legal_entities entity
      ON entity.tenant_id = place.tenant_id AND entity.organization_party_id = place.party_id
    WHERE place.tenant_id = new.tenant_id AND place.id = new.place_id AND entity.id = new.legal_entity_id
  ) THEN
    RAISE EXCEPTION 'a branch works from a place of its own legal entity'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'branches_place_fkey';
  END IF;

  RETURN new;
END;
$$;--> statement-breakpoint
CREATE TRIGGER branches_own_place_trigger
BEFORE INSERT OR UPDATE OF place_id, legal_entity_id ON party.branches
FOR EACH ROW EXECUTE FUNCTION party.require_own_place();
