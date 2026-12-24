import { and, asc, eq, isNull, lt } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { reminderHolds } from "../../../../db/schema/communication.ts"
import {
  CalendarDate,
  Database,
  type DatabaseFailure,
  formatSignedMinor,
  requireSignedMajorToMinor,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  legalEntityCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { OverdueDocument, SettlementService } from "../../settlement/mod.ts"
import { CommunicationCapabilities } from "./capabilities.ts"

export const BrokenPromisesInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Uuid,
  asOf: CalendarDate,
})

/** A day by which a customer said they would pay, and what is still open after it. */
export const BrokenPromise = Schema.Struct({
  holdId: Uuid,
  partyId: Uuid,
  /** Null when the promise was for everything that the customer owed. */
  invoiceId: Schema.NullOr(Uuid),
  promisedFor: CalendarDate,
  reason: Schema.String,
  /** Who took the promise. */
  setBy: Schema.String,
  openAmount: OverdueDocument.fields.openAmount,
  documents: Schema.Array(OverdueDocument),
})

export type BrokenPromise = Schema.Schema.Type<typeof BrokenPromise>

/** Finds promises to pay that were not kept (ADR-0212). */
export interface PaymentPromiseService {
  /** The promises whose day is past and whose invoices are still open, the oldest first. */
  readonly listBroken: (
    input: Schema.Codec.Encoded<typeof BrokenPromisesInput>,
  ) => Effect.Effect<
    ReadonlyArray<BrokenPromise>,
    AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
}

export const PaymentPromiseService = Context.Service<PaymentPromiseService>(
  "tumaata/PaymentPromiseService",
)

type Promised = Pick<BrokenPromise, "invoiceId" | "promisedFor">

const minor = (value: string) => requireSignedMajorToMinor(value, 2)

/** A promise about a whole customer covers what was due by the promised day, not what came due later. */
export const promisedDocuments = (
  { invoiceId, promisedFor }: Promised,
  overdue: ReadonlyArray<OverdueDocument>,
) =>
  overdue.filter((document) =>
    invoiceId === null ? document.dueDate <= promisedFor : document.invoiceId === invoiceId,
  )

const makePaymentPromises = Effect.gen(function* () {
  const database = yield* Database
  const settlement = yield* SettlementService
  const ofEntity = legalEntityCommand(yield* AuthorizationService)

  const listBroken = Effect.fn("PaymentPromiseService.listBroken")(function* (
    input: Schema.Codec.Encoded<typeof BrokenPromisesInput>,
  ) {
    const scope = yield* ofEntity(
      BrokenPromisesInput,
      CommunicationCapabilities.reminderRead,
    )(input)

    const { tenantId, legalEntityId, asOf } = scope

    const past = yield* database.query(
      (db) =>
        db
          .select()
          .from(reminderHolds)
          .where(
            and(
              eq(reminderHolds.tenantId, tenantId),
              eq(reminderHolds.legalEntityId, legalEntityId),
              eq(reminderHolds.kind, "promised"),
              isNull(reminderHolds.releasedAt),
              // The promised day is still in time.
              lt(reminderHolds.until, asOf),
            ),
          )
          .orderBy(asc(reminderHolds.until), asc(reminderHolds.id)),
      "communication.payment_promise.past",
    )

    if (past.length === 0) return []

    const report = { ...scope, side: "receivable" as const }
    const overdue = Map.groupBy(yield* settlement.listOverdue(report), ({ partyId }) => partyId)

    const received = new Map(
      (yield* settlement.aging(report)).rows.map((row) => [row.partyId, minor(row.unapplied)]),
    )

    return past.flatMap((row): ReadonlyArray<BrokenPromise> => {
      const promise = { invoiceId: row.invoiceId, promisedFor: row.until! }
      const documents = promisedDocuments(promise, overdue.get(row.partyId) ?? [])
      const open = documents.reduce((sum, { openAmount }) => sum + minor(openAmount), 0n)

      // Money that came in and is not applied yet is not a broken promise.
      if (open + (received.get(row.partyId) ?? 0n) <= 0n) return []

      return documents.length === 0
        ? []
        : [
            {
              ...promise,
              holdId: row.id,
              partyId: row.partyId,
              reason: row.reason,
              setBy: row.setBy,
              openAmount: formatSignedMinor(open, 2),
              documents,
            },
          ]
    })
  })

  return { listBroken } satisfies PaymentPromiseService
})

export const PaymentPromiseLive = Layer.effect(PaymentPromiseService, makePaymentPromises)
