import { and, desc, eq, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { billExceptions } from "../../../../db/schema/billing.ts"
import {
  type DatabaseService,
  isDatabaseConstraint,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { type LegalEntityDayService, PartyNotFound } from "../../party/mod.ts"
import type { BillException, BillLookalikeOverrides } from "./contract.ts"
import { BillExceptionPeriodInvalid } from "./errors.ts"

/** The longest an exception lasts before somebody has to decide it again. */
const MAX_DAYS = 366

type Supplier = {
  readonly tenantId: string
  readonly legalEntityId: string
  readonly partyId: string
}

type Row = typeof billExceptions.$inferSelect

const daysAfter = (day: string, days: number) => {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)

  return date.toISOString().slice(0, 10)
}

/** What a row sets for the four cases; a case that it leaves out follows the legal entity. */
const overridesOf = ({ sameNumber, otherWriting, oneCharacter, sameDayTotal }: Row) =>
  ({
    ...(sameNumber !== null && { sameNumber }),
    ...(otherWriting !== null && { otherWriting }),
    ...(oneCharacter !== null && { oneCharacter }),
    ...(sameDayTotal !== null && { sameDayTotal }),
  }) satisfies BillLookalikeOverrides

/**
 * What a legal entity decided for one supplier instead of its own settings, with a reason and an end (BIL-BILL-6).
 * Every change is a row; the last one of a supplier counts through its last day.
 */
export const makeBillExceptions = (database: DatabaseService, days: LegalEntityDayService) => {
  const today = ({ tenantId, legalEntityId }: Supplier) =>
    days.current({ tenantId, legalEntityId }).pipe(
      Effect.map((day) => day.today),
      // The caller was authorized in this legal entity, and its tenant has a time zone.
      Effect.catchTags({ LegalEntityNotFound: Effect.die, TenantTimeZoneUnknown: Effect.die }),
    )

  /** The exception that counts for a supplier now. */
  const current = Effect.fnUntraced(function* (supplier: Supplier) {
    const [last] = yield* database.query(
      (db) =>
        db
          .select()
          .from(billExceptions)
          .where(
            and(
              eq(billExceptions.tenantId, supplier.tenantId),
              eq(billExceptions.legalEntityId, supplier.legalEntityId),
              eq(billExceptions.partyId, supplier.partyId),
            ),
          )
          .orderBy(desc(billExceptions.id))
          .limit(1),
      "billing.bill_exception.current",
    )

    if (last === undefined || last.validTo === null || last.validTo < (yield* today(supplier))) {
      return undefined
    }

    return { id: last.id, overrides: overridesOf(last) }
  })

  const add = (row: Omit<typeof billExceptions.$inferInsert, "id">) =>
    database
      .query(
        (db) => db.insert(billExceptions).values({ id: uuidv7(), ...row }),
        "billing.bill_exception.add",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "bill_exceptions_party_fkey", "23503")
            ? new PartyNotFound({ tenantId: row.tenantId, partyId: row.partyId })
            : error,
        ),
      )

  const set = Effect.fnUntraced(function* (
    supplier: Supplier,
    configuredBy: string,
    asked: {
      readonly validTo: string
      readonly reason: string
      readonly overrides: BillLookalikeOverrides
    },
  ) {
    const from = yield* today(supplier)
    const latest = daysAfter(from, MAX_DAYS)

    if (asked.validTo < from || asked.validTo > latest) {
      return yield* Effect.fail(
        new BillExceptionPeriodInvalid({ tenantId: supplier.tenantId, earliest: from, latest }),
      )
    }

    const { tenantId, legalEntityId, partyId } = supplier
    const { validTo, reason, overrides } = asked
    yield* add({ tenantId, legalEntityId, partyId, ...overrides, validTo, reason, configuredBy })
  })

  /** Ends it today; without one that counts nothing is added. */
  const end = Effect.fnUntraced(function* (
    supplier: Supplier,
    configuredBy: string,
    reason: string,
  ) {
    if ((yield* current(supplier)) === undefined) return

    const { tenantId, legalEntityId, partyId } = supplier
    yield* add({ tenantId, legalEntityId, partyId, validTo: null, reason, configuredBy })
  })

  /** Every exception of a legal entity, or of one supplier, the newest first, with what became of it. */
  const list = Effect.fnUntraced(function* (
    tenantId: string,
    legalEntityId: string,
    partyId: string | undefined,
  ) {
    const rows = yield* database.query(
      (db) =>
        db
          .select({
            row: billExceptions,
            isLast: sql<boolean>`${billExceptions.id} = first_value(${billExceptions.id}) over (
              partition by ${billExceptions.partyId} order by ${billExceptions.id} desc
            )`,
          })
          .from(billExceptions)
          .where(
            and(
              eq(billExceptions.tenantId, tenantId),
              eq(billExceptions.legalEntityId, legalEntityId),
              partyId === undefined ? undefined : eq(billExceptions.partyId, partyId),
            ),
          )
          .orderBy(desc(billExceptions.id))
          .limit(500),
      "billing.bill_exception.list",
    )

    if (rows.length === 0) return []

    const day = yield* today({ tenantId, legalEntityId, partyId: "" })

    return rows.map(({ row, isLast }): BillException => {
      const over = row.validTo !== null && row.validTo < day

      return {
        id: row.id,
        partyId: row.partyId,
        lookalikes: overridesOf(row),
        validTo: row.validTo,
        reason: row.reason,
        configuredBy: row.configuredBy,
        configuredAt: row.configuredAt.toISOString(),
        state: row.validTo === null ? "ending" : !isLast ? "replaced" : over ? "expired" : "counts",
      }
    })
  })

  return { current, set, end, list }
}

export type BillExceptions = ReturnType<typeof makeBillExceptions>
