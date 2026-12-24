import { asc, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import { Database } from "../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { unitCodes } from "../db/schema.ts"
import { LocalizationIdCapabilities } from "./capabilities.ts"
import { builtInUnitCodes, coretaxUnits } from "./coretax-units.ts"
import { ListUnitCodesInput, SetUnitCodeInput, UnitCodeService } from "./tax-invoice-contract.ts"

/** The codes a tenant set, by unit. */
export const makeUnitCodeReader = Effect.gen(function* () {
  const database = yield* Database

  return (tenantId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ unit: unitCodes.unit, code: unitCodes.code })
            .from(unitCodes)
            .where(eq(unitCodes.tenantId, tenantId))
            .orderBy(asc(unitCodes.unit)),
        "localization_id.unit_code.read",
      )
      .pipe(Effect.map((rows) => new Map(rows.map(({ unit, code }) => [unit, code]))))
})

export const makeUnitCodeService = Effect.gen(function* () {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)
  const ownCodes = yield* makeUnitCodeReader

  const list = Effect.fn("UnitCodeService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListUnitCodesInput>,
  ) {
    const { tenantId } = yield* authorized(
      ListUnitCodesInput,
      LocalizationIdCapabilities.setupApply,
    )(input)

    const own = yield* ownCodes(tenantId)

    return [...new Map([...builtInUnitCodes, ...own])]
      .map(([unit, code]) => ({
        unit,
        code,
        name: coretaxUnits.get(code) ?? code,
        own: own.has(unit),
      }))
      .toSorted((left, right) => left.unit.localeCompare(right.unit))
  })

  const set = Effect.fn("UnitCodeService.set")(function* (
    input: Schema.Codec.Encoded<typeof SetUnitCodeInput>,
  ) {
    const { principal, tenantId, unit, code } = yield* authorized(
      SetUnitCodeInput,
      LocalizationIdCapabilities.setupApply,
    )(input)

    const change = { code, updatedBy: principal.userAccountId, updatedAt: new Date() }

    yield* database.query(
      (db) =>
        db
          .insert(unitCodes)
          .values({ tenantId, unit, ...change })
          .onConflictDoUpdate({ target: [unitCodes.tenantId, unitCodes.unit], set: change }),
      "localization_id.unit_code.set",
    )

    return { unit, code, name: coretaxUnits.get(code) ?? code, own: true }
  })

  return { list, set } satisfies UnitCodeService
})

export const UnitCodesLive = Layer.effect(UnitCodeService, makeUnitCodeService)
