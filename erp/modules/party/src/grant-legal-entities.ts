import { and, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { legalEntities } from "../../../../db/schema/party.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import { GrantLegalEntities } from "../../../../framework/modules/authorization/mod.ts"

/** Tells Authorization whether the legal entity of a role grant exists (ADR-0187). */
export const PartyGrantLegalEntitiesLive = Layer.effect(
  GrantLegalEntities,
  Effect.map(Database, (database) => ({
    exists: (tenantId, legalEntityId) =>
      database
        .query(
          (db) =>
            db
              .select({ id: legalEntities.id })
              .from(legalEntities)
              .where(
                and(eq(legalEntities.tenantId, tenantId), eq(legalEntities.id, legalEntityId)),
              ),
          "party.legal_entity.exists",
        )
        .pipe(Effect.map((rows) => rows.length > 0)),
  })),
)
