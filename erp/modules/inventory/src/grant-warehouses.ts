import { and, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { warehouses } from "../../../../db/schema/inventory.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import { GrantWarehouses } from "../../../../framework/modules/authorization/mod.ts"

/** Tells Authorization which legal entity the warehouse of a role grant belongs to (ADR-0199). */
export const InventoryGrantWarehousesLive = Layer.effect(
  GrantWarehouses,
  Effect.map(Database, (database) => ({
    legalEntityOf: (tenantId, warehouseId) =>
      database
        .query(
          (db) =>
            db
              .select({ legalEntityId: warehouses.legalEntityId })
              .from(warehouses)
              .where(and(eq(warehouses.tenantId, tenantId), eq(warehouses.id, warehouseId))),
          "inventory.warehouse.legal_entity",
        )
        .pipe(Effect.map(([warehouse]) => warehouse?.legalEntityId ?? null)),
  })),
)
