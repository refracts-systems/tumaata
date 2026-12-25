import { and, asc, eq, isNull } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { orderAdvanceRequests } from "../../../../db/schema/sales.ts"
import { Database, uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  type AdvanceRequest,
  type AdvanceRequestOperations,
  CancelAdvanceRequestInput,
  OrderAdvanceRequestsInput,
  RequestAdvanceInput,
} from "./advances-contract.ts"
import { SalesCapabilities } from "./capabilities.ts"
import {
  AdvanceOutstanding,
  AdvanceRequestIdInUse,
  AdvanceRequestNotFound,
  CustomerLegalEntityRequired,
  SalesOrderInvalidState,
} from "./errors.ts"
import { OrderAdvancesReceived } from "./order-advances.ts"
import { holdOrder, requireReadableOrder } from "./order-scope.ts"
import { major, minor } from "./quotation.ts"

/** One request as its owner shows it. */
export const requestOf = (row: typeof orderAdvanceRequests.$inferSelect): AdvanceRequest => ({
  id: row.id,
  tenantId: row.tenantId,
  orderId: row.orderId,
  amount: major(minor(row.amount)),
  dueOn: row.dueOn,
  holdsDelivery: row.holdsDelivery,
  cancelled: row.cancelledAt !== null,
})

/** Refuses a delivery while an advance that holds the order has not come in (SAL-ADV-1). */
export const makeAdvanceHold = Effect.gen(function* () {
  const database = yield* Database
  const advances = yield* OrderAdvancesReceived

  return Effect.fnUntraced(function* (tenantId: string, orderId: string) {
    const holding = yield* database.query(
      (db) =>
        db
          .select({ amount: orderAdvanceRequests.amount })
          .from(orderAdvanceRequests)
          .where(
            and(
              eq(orderAdvanceRequests.tenantId, tenantId),
              eq(orderAdvanceRequests.orderId, orderId),
              eq(orderAdvanceRequests.holdsDelivery, true),
              isNull(orderAdvanceRequests.cancelledAt),
            ),
          ),
      "sales.advance_request.holding",
    )

    if (holding.length === 0) return

    const requested = holding.reduce((sum, { amount }) => sum + minor(amount), 0n)
    const received = yield* advances.received({ tenantId, orderId })

    if (minor(received) < requested) {
      return yield* Effect.fail(
        new AdvanceOutstanding({ tenantId, orderId, requested: major(requested), received }),
      )
    }
  })
})

/** Requests to pay part of an order before its invoice; Settlement knows what came in. */
export const makeAdvanceRequests = Effect.gen(function* () {
  const database = yield* Database
  const reaching = reachingCommand(yield* AuthorizationService)

  const findRequest = (tenantId: string, requestId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(orderAdvanceRequests)
            .where(
              and(
                eq(orderAdvanceRequests.tenantId, tenantId),
                eq(orderAdvanceRequests.id, requestId),
              ),
            ),
        "sales.advance_request.find",
      )
      .pipe(Effect.map((rows) => (rows[0] === undefined ? undefined : requestOf(rows[0]))))

  const requestAdvance = Effect.fn("SalesDocumentService.requestAdvance")(function* (
    input: Schema.Codec.Encoded<typeof RequestAdvanceInput>,
  ) {
    const { decoded, require } = yield* reaching(
      RequestAdvanceInput,
      SalesCapabilities.orderAdvanceRequest,
    )(input)

    const { tenantId, orderId, amount, dueOn, holdsDelivery } = decoded
    const requestId = decoded.requestId ?? uuidv7()

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const order = yield* holdOrder(database, tenantId, orderId)
        yield* require(order.legalEntityId)

        const recorded = yield* findRequest(tenantId, requestId)

        if (recorded !== undefined) {
          const same =
            recorded.orderId === orderId &&
            minor(recorded.amount) === minor(amount) &&
            recorded.dueOn === dueOn &&
            recorded.holdsDelivery === holdsDelivery

          return same
            ? recorded
            : yield* Effect.fail(new AdvanceRequestIdInUse({ tenantId, requestId }))
        }

        if (order.legalEntityId === null) {
          return yield* Effect.fail(
            new CustomerLegalEntityRequired({ tenantId, customerId: order.customerId }),
          )
        }

        if (order.status !== "confirmed") {
          return yield* Effect.fail(
            new SalesOrderInvalidState({ tenantId, orderId, status: order.status }),
          )
        }

        const [row] = yield* database.query(
          (db) =>
            db
              .insert(orderAdvanceRequests)
              .values({
                id: requestId,
                tenantId,
                orderId,
                amount,
                dueOn,
                holdsDelivery,
                requestedBy: decoded.principal.userAccountId,
              })
              .returning(),
          "sales.advance_request.insert",
        )

        return requestOf(row!)
      }),
      "sales.advance_request.atomic",
    )
  })

  const cancelAdvanceRequest = Effect.fn("SalesDocumentService.cancelAdvanceRequest")(function* (
    input: Schema.Codec.Encoded<typeof CancelAdvanceRequestInput>,
  ) {
    const { decoded, require } = yield* reaching(
      CancelAdvanceRequestInput,
      SalesCapabilities.orderAdvanceRequest,
    )(input)

    const { tenantId, requestId } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const missing = new AdvanceRequestNotFound({ tenantId, requestId })
        const found = yield* findRequest(tenantId, requestId)

        if (found === undefined) return yield* Effect.fail(missing)

        const order = yield* holdOrder(database, tenantId, found.orderId).pipe(
          Effect.catchTag("SalesOrderNotFound", () => Effect.fail(missing)),
        )

        yield* require(order.legalEntityId)
        yield* database.query(
          (db) =>
            db
              .update(orderAdvanceRequests)
              .set({ cancelledAt: new Date() })
              .where(
                and(
                  eq(orderAdvanceRequests.tenantId, tenantId),
                  eq(orderAdvanceRequests.id, requestId),
                  isNull(orderAdvanceRequests.cancelledAt),
                ),
              ),
          "sales.advance_request.cancel",
        )

        return { ...found, cancelled: true }
      }),
      "sales.advance_request.cancel.atomic",
    )
  })

  const listAdvanceRequests = Effect.fn("SalesDocumentService.listAdvanceRequests")(function* (
    input: Schema.Codec.Encoded<typeof OrderAdvanceRequestsInput>,
  ) {
    const { decoded, within } = yield* reaching(
      OrderAdvanceRequestsInput,
      SalesCapabilities.orderRead,
    )(input)

    const { tenantId, orderId } = decoded

    yield* requireReadableOrder(database, { tenantId, orderId, within })

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(orderAdvanceRequests)
          .where(
            and(
              eq(orderAdvanceRequests.tenantId, tenantId),
              eq(orderAdvanceRequests.orderId, orderId),
            ),
          )
          .orderBy(asc(orderAdvanceRequests.dueOn), asc(orderAdvanceRequests.id)),
      "sales.advance_request.list",
    )

    return rows.map(requestOf)
  })

  return {
    requestAdvance,
    cancelAdvanceRequest,
    listAdvanceRequests,
  } satisfies AdvanceRequestOperations
})
