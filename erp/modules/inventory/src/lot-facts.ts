import { and, asc, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { lotCorrections, lots } from "../../../../db/schema/inventory.ts"
import {
  type DatabaseService,
  type DrizzleTransaction,
  omitUndefined,
} from "../../../../framework/foundation/mod.ts"
import {
  type AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import { TrackedIdentityInvalid, TrackedIdentityUnavailable } from "./errors.ts"
import type { StockIdentity } from "./stock-identity.ts"
import { CorrectLotInput, type LotFacts } from "./stock-keeping-contract.ts"

type LotOfItem = NonNullable<StockIdentity["lots"]>[number]

export type Facts = Schema.Schema.Type<typeof LotFacts>

/** The columns of the facts of a lot. */
export const factsOfLot = {
  expiryDate: lots.expiryDate,
  producedOn: lots.producedOn,
  supplierLot: lots.supplierLot,
}

const NAMES = {
  expiryDate: "expiry date",
  producedOn: "production date",
  supplierLot: "supplier lot",
} as const

/** The facts a line names of a lot; the others are left out. */
export const factsNamed = ({ expiry, producedOn, supplierLot }: LotOfItem): Partial<Facts> =>
  omitUndefined({ expiryDate: expiry, producedOn, supplierLot })

const FACTS = ["expiryDate", "producedOn", "supplierLot"] as const

/** Why the facts named are not those of the lot, or nothing when they agree. */
export const differingFact = (recorded: Facts, lot: LotOfItem) => {
  const named = factsNamed(lot)
  const fact = FACTS.find((name) => named[name] !== undefined && named[name] !== recorded[name])

  return fact === undefined
    ? undefined
    : `lot ${lot.code} is recorded with ${NAMES[fact]} ${recorded[fact] ?? "unknown"}, not ${named[fact]}`
}

/** Why a new lot cannot have the facts named: it cannot expire before it was made. */
export const impossibleFacts = ({ code, producedOn, expiry }: LotOfItem) =>
  producedOn !== undefined && expiry !== undefined && expiry < producedOn
    ? `lot ${code} expires before its production date`
    : undefined

/** The first lot named with facts that its record does not have (`INV-TRK-10`). */
export const lotFactsProblem = async (
  tx: DrizzleTransaction,
  tenantId: string,
  itemId: string,
  identity: StockIdentity | undefined,
) => {
  for (const lot of identity?.lots ?? []) {
    if (Object.keys(factsNamed(lot)).length === 0) continue

    const [recorded] = await tx
      .select(factsOfLot)
      .from(lots)
      .where(and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId), eq(lots.code, lot.code)))

    const problem = recorded === undefined ? impossibleFacts(lot) : differingFact(recorded, lot)

    if (problem !== undefined) return problem
  }

  return undefined
}

/** What a lot was recorded with before each correction, the oldest first. */
export const correctionsOf = async (tx: DrizzleTransaction, tenantId: string, lotId: string) => {
  const rows = await tx
    .select()
    .from(lotCorrections)
    .where(and(eq(lotCorrections.tenantId, tenantId), eq(lotCorrections.lotId, lotId)))
    .orderBy(asc(lotCorrections.createdAt), asc(lotCorrections.id))

  return rows.map((row) => ({
    before: {
      expiryDate: row.expiryDateBefore,
      producedOn: row.producedOnBefore,
      supplierLot: row.supplierLotBefore,
    },
    reason: row.reason,
    correctedBy: row.correctedBy,
    correctedAt: row.createdAt.toISOString(),
  }))
}

/** Corrects what a lot is recorded with and keeps what it was (ADR-0217). */
export const makeCorrectLot = (database: DatabaseService, authorization: AuthorizationService) => {
  const authorized = scopedCommand(authorization)

  return Effect.fn("StockKeepingService.correctLot")(function* (
    input: Schema.Codec.Encoded<typeof CorrectLotInput>,
  ) {
    // A lot can be in warehouses of every legal entity, so the grant is for the tenant.
    const decoded = yield* authorized(CorrectLotInput, InventoryCapabilities.lotCorrect)(input)
    const { tenantId, itemId, code, facts, reason, principal } = decoded

    if (
      facts.producedOn !== null &&
      facts.expiryDate !== null &&
      facts.expiryDate < facts.producedOn
    )
      return yield* Effect.fail(
        new TrackedIdentityInvalid({
          tenantId,
          itemId,
          reason: `lot ${code} expires before its production date`,
        }),
      )

    const corrected = yield* database.transaction(async (tx) => {
      const [lot] = await tx
        .select({ id: lots.id, ...factsOfLot })
        .from(lots)
        .where(and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId), eq(lots.code, code)))
        .for("update")

      if (lot === undefined) return undefined

      if (FACTS.some((fact) => lot[fact] !== facts[fact])) {
        await tx.insert(lotCorrections).values({
          tenantId,
          lotId: lot.id,
          expiryDateBefore: lot.expiryDate,
          producedOnBefore: lot.producedOn,
          supplierLotBefore: lot.supplierLot,
          reason,
          correctedBy: principal.userAccountId,
        })
        await tx
          .update(lots)
          .set(facts)
          .where(and(eq(lots.tenantId, tenantId), eq(lots.id, lot.id)))
      }

      return {
        lotId: lot.id,
        code,
        itemId,
        ...facts,
        corrections: await correctionsOf(tx, tenantId, lot.id),
      }
    }, "inventory.lot.correct")

    return (
      corrected ??
      (yield* Effect.fail(new TrackedIdentityUnavailable({ tenantId, itemId, identity: code })))
    )
  })
}
