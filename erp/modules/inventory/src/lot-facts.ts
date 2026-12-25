import { and, asc, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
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
import { CorrectLotInput, type LotFacts, RenewLotInput } from "./stock-keeping-contract.ts"

type LotOfItem = NonNullable<StockIdentity["lots"]>[number]

export type Facts = Schema.Schema.Type<typeof LotFacts>

/** The columns of the facts of a lot. */
export const factsOfLot = {
  expiryDate: lots.expiryDate,
  producedOn: lots.producedOn,
  retestOn: lots.retestOn,
  supplierLot: lots.supplierLot,
}

const NAMES = {
  expiryDate: "expiry date",
  producedOn: "production date",
  retestOn: "retest date",
  supplierLot: "supplier lot",
} as const

/** The facts a line names of a lot; the others are left out. */
export const factsNamed = ({
  expiry,
  producedOn,
  retestOn,
  supplierLot,
}: LotOfItem): Partial<Facts> =>
  omitUndefined({ expiryDate: expiry, producedOn, retestOn, supplierLot })

const FACTS = ["expiryDate", "producedOn", "retestOn", "supplierLot"] as const

/** Why the facts named are not those of the lot, or nothing when they agree. */
export const differingFact = (recorded: Facts, lot: LotOfItem) => {
  const named = factsNamed(lot)
  const fact = FACTS.find((name) => named[name] !== undefined && named[name] !== recorded[name])

  return fact === undefined
    ? undefined
    : `lot ${lot.code} is recorded with ${NAMES[fact]} ${recorded[fact] ?? "unknown"}, not ${named[fact]}`
}

/** The dates of a lot in the only order that is possible, each with what it says about the next. */
const impossibleOrder = (
  code: string,
  {
    expiryDate,
    producedOn,
    retestOn,
  }: { [Fact in Exclude<keyof Facts, "supplierLot">]?: Facts[Fact] },
) => {
  const after = (first: string | null | undefined, second: string | null | undefined) =>
    (first ?? null) !== null && (second ?? null) !== null && first! > second!

  if (after(producedOn, expiryDate)) return `lot ${code} expires before its production date`

  if (after(producedOn, retestOn)) return `lot ${code} is tested again before its production date`

  return after(retestOn, expiryDate)
    ? `lot ${code} is tested again only after it expired`
    : undefined
}

/** Why a new lot cannot have the facts named. */
export const impossibleFacts = (lot: LotOfItem) => impossibleOrder(lot.code, factsNamed(lot))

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
      retestOn: row.retestOnBefore,
      supplierLot: row.supplierLotBefore,
    },
    reason: row.reason,
    source: row.sourceType === null ? null : { type: row.sourceType, id: row.sourceId! },
    correctedBy: row.correctedBy,
    correctedAt: row.createdAt.toISOString(),
  }))
}

type ChangeOfFacts = {
  readonly tenantId: string
  readonly itemId: string
  readonly code: string
  readonly reason: string
  readonly source?: { readonly type: string; readonly id: string }
  readonly principal: { readonly userAccountId: string }
  /** The facts as they should be, from what is recorded; or why they cannot change so. */
  readonly next: (recorded: Facts) => Facts | string
}

/**
 * Changes the facts of a lot and keeps what they were. The same facts again record nothing. Gives the
 * lot, or why it stays as it is, or nothing when there is no such lot.
 */
const changeFacts = async (tx: DrizzleTransaction, change: ChangeOfFacts) => {
  const { tenantId, itemId, code, reason, source, principal } = change

  const [found] = await tx
    .select({ id: lots.id, ...factsOfLot })
    .from(lots)
    .where(and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId), eq(lots.code, code)))
    .for("update")

  if (found === undefined) return undefined

  const { id: lotId, ...recorded } = found
  const facts = change.next(recorded)

  if (Predicate.isString(facts)) return facts

  const impossible = impossibleOrder(code, facts)

  if (impossible !== undefined) return impossible

  if (FACTS.some((fact) => recorded[fact] !== facts[fact])) {
    await tx.insert(lotCorrections).values({
      tenantId,
      lotId,
      expiryDateBefore: recorded.expiryDate,
      producedOnBefore: recorded.producedOn,
      retestOnBefore: recorded.retestOn,
      supplierLotBefore: recorded.supplierLot,
      reason,
      sourceType: source?.type ?? null,
      sourceId: source?.id ?? null,
      correctedBy: principal.userAccountId,
    })
    await tx
      .update(lots)
      .set(facts)
      .where(and(eq(lots.tenantId, tenantId), eq(lots.id, lotId)))
  }

  return {
    lotId,
    code,
    itemId,
    ...facts,
    corrections: await correctionsOf(tx, tenantId, lotId),
  }
}

/** Runs a change of facts and turns why it cannot be into a failure. */
const changing = Effect.fnUntraced(function* (database: DatabaseService, change: ChangeOfFacts) {
  const { tenantId, itemId, code } = change

  const changed = yield* database.transaction(
    (tx) => changeFacts(tx, change),
    "inventory.lot.change_facts",
  )

  if (Predicate.isString(changed)) {
    return yield* Effect.fail(new TrackedIdentityInvalid({ tenantId, itemId, reason: changed }))
  }

  return (
    changed ??
    (yield* Effect.fail(new TrackedIdentityUnavailable({ tenantId, itemId, identity: code })))
  )
})

/** Corrects what a lot is recorded with and keeps what it was (ADR-0217). */
export const makeCorrectLot = (database: DatabaseService, authorization: AuthorizationService) =>
  Effect.fn("StockKeepingService.correctLot")(function* (
    input: Schema.Codec.Encoded<typeof CorrectLotInput>,
  ) {
    // A lot can be in warehouses of every legal entity, so the grant is for the tenant.
    const { facts, ...decoded } = yield* scopedCommand(authorization)(
      CorrectLotInput,
      InventoryCapabilities.lotCorrect,
    )(input)

    return yield* changing(database, { ...decoded, next: () => facts })
  })

/** Moves the retest date of a lot that was tested again (ADR-0226). */
export const makeRenewLot = (database: DatabaseService, authorization: AuthorizationService) =>
  Effect.fn("StockConditionService.renewLot")(function* (
    input: Schema.Codec.Encoded<typeof RenewLotInput>,
  ) {
    const { retestOn, ...decoded } = yield* scopedCommand(authorization)(
      RenewLotInput,
      InventoryCapabilities.lotRenew,
    )(input)

    return yield* changing(database, {
      ...decoded,
      next: (recorded) =>
        recorded.retestOn !== null && recorded.retestOn > retestOn
          ? `lot ${decoded.code} is good until ${recorded.retestOn}, and a test does not shorten that`
          : { ...recorded, retestOn },
    })
  })
