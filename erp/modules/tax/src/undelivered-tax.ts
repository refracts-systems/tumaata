import { and, eq, inArray } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { taxCodes } from "../../../../db/schema/tax.ts"
import { Database, type DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import type { UndeliveredTax } from "./contract.ts"

/**
 * What tax codes say about input tax without a supply, by id (TAX-SUPPLY-1). For a module that already checked
 * who asks: whoever may read a bill may know what happens to its tax, also without a right to the tax codes.
 */
export const UndeliveredTaxReader = Context.Service<
  (
    tenantId: string,
    taxCodeIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, UndeliveredTax>, DatabaseFailure>
>("tumaata/Tax/UndeliveredTaxReader")

export const UndeliveredTaxReaderLive = Layer.effect(
  UndeliveredTaxReader,
  Effect.gen(function* () {
    const database = yield* Database

    return (tenantId, taxCodeIds) =>
      taxCodeIds.length === 0
        ? Effect.succeed(new Map())
        : database
            .query(
              (db) =>
                db
                  .select({ id: taxCodes.id, undelivered: taxCodes.undelivered })
                  .from(taxCodes)
                  .where(
                    and(eq(taxCodes.tenantId, tenantId), inArray(taxCodes.id, [...taxCodeIds])),
                  ),
              "tax.tax_code.undelivered",
            )
            .pipe(Effect.map((codes) => new Map(codes.map((code) => [code.id, code.undelivered]))))
  }),
)
