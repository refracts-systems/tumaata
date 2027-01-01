import { and, eq } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { orders } from "../../../../db/schema/sales.ts"
import {
  Database,
  type DatabaseFailure,
  draftWriters,
  FinancialMajorAmount,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import {
  type ApprovalRateMissing,
  ApprovalService,
  type ApprovalSubject,
  standsFor,
} from "../../../../framework/modules/approvals/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import { SalesOrderInvalidState, SalesOrderNotFound } from "./errors.ts"
import { basisPoints, discountedPrice, formatPercent, minor } from "./quotation.ts"

/**
 * What an order without a quotation states to its approval policy: its total, its highest discount
 * against the price list, and whether every line had a list price to compare with.
 */
export const OrderApprovalSubject = {
  subjectType: "sales.order",
  measures: [
    { name: "discount_percent", kind: "percent", choices: [] },
    { name: "price_basis", kind: "choice", choices: ["listed", "unlisted"] },
  ],
} as const satisfies ApprovalSubject

/** The discount that turns the list price into this price, as a quotation would have named it. */
export const impliedDiscount = (listPrice: string, unitPrice: string) => {
  const list = minor(listPrice)
  const given = list - minor(unitPrice)

  if (given <= 0n) return "0.00"
  const below = formatPercent((given * 10_000n) / list)

  // A price that this percent does not reach, also after rounding, took a little more.
  return minor(discountedPrice(listPrice, below)) <= minor(unitPrice)
    ? below
    : formatPercent(basisPoints(below) + 1n)
}

/** What a direct order gives away, read when its lines are written. */
export const orderPricing = (
  lines: ReadonlyArray<{ readonly itemId: string; readonly unitPrice: string }>,
  listed: ReadonlyMap<string, string>,
) => {
  let highest = 0n
  let priceBasis: "listed" | "unlisted" = "listed"

  for (const { itemId, unitPrice } of lines) {
    const listPrice = listed.get(itemId)

    if (listPrice === undefined) {
      priceBasis = "unlisted"
      continue
    }

    const discount = basisPoints(impliedDiscount(listPrice, unitPrice))

    if (discount > highest) highest = discount
  }

  return { discountPercent: formatPercent(highest), priceBasis }
}

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** Whether an order still misses the approval that its policy asks for. */
export interface OrderApprovalCheck {
  /**
   * Null when nothing is missing, else the status of its request, or `missing` without one. Asked in the
   * transaction that confirms the order, which uses the approval.
   */
  readonly missing: (order: {
    readonly principal: Schema.Schema.Type<typeof Principal>
    readonly tenantId: string
    readonly orderId: string
  }) => Effect.Effect<string | null, ApprovalRateMissing | CommonFailure>
}

export const OrderApprovalCheck = Context.Service<OrderApprovalCheck>("tumaata/OrderApprovalCheck")

/** For compositions without approvals: no policy asks for anything. */
export const NoOrderApprovalCheckLive = Layer.succeed(OrderApprovalCheck, {
  missing: () => Effect.succeed(null),
})

export const RequestOrderApprovalInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  orderId: Uuid,
})

export const OrderApproval = Schema.Struct({
  orderId: Uuid,
  amount: FinancialMajorAmount,
  /** Of the amount; null is the base currency of the legal entity. */
  currency: Schema.NullOr(Schema.String),
  discountPercent: Schema.String,
  /** An order from a quotation was reviewed before its quotation was sent. */
  priceBasis: Schema.Literals(["quotation", "listed", "unlisted"]),
  /** The status of its request; null when its policy asks for none. */
  status: Schema.NullOr(Schema.String),
})

export type OrderApproval = Schema.Schema.Type<typeof OrderApproval>

const makeOrderReview = Effect.gen(function* () {
  const database = yield* Database
  const approvals = yield* ApprovalService

  const load = (
    { tenantId, orderId }: { readonly tenantId: string; readonly orderId: string },
    hold = false,
  ) =>
    database
      .query((db) => {
        const query = db
          .select({
            status: orders.status,
            amount: orders.total,
            currency: orders.currency,
            discountPercent: orders.discountPercent,
            priceBasis: orders.priceBasis,
            legalEntityId: orders.legalEntityId,
            createdBy: orders.createdBy,
            changedBy: orders.draftChangedBy,
          })
          .from(orders)
          .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))

        return hold ? query.for("update") : query
      }, "sales.order.review")
      .pipe(Effect.map(([row]) => row && { ...row, amount: row.amount ?? "0.00" }))

  type Order = NonNullable<Effect.Success<ReturnType<typeof load>>>

  const factsOf = ({ legalEntityId, amount, currency, discountPercent, priceBasis }: Order) => ({
    legalEntityId,
    amount,
    currency,
    measures: { discount_percent: discountPercent, price_basis: priceBasis },
  })

  const isAsked = (
    scope: Pick<Schema.Schema.Type<typeof RequestOrderApprovalInput>, "principal" | "tenantId">,
    order: Order,
  ) =>
    order.priceBasis === "quotation"
      ? Effect.succeed(false)
      : approvals.isRequired({
          ...scope,
          subjectType: OrderApprovalSubject.subjectType,
          ...factsOf(order),
        })

  return { load, factsOf, isAsked, approvals, database }
})

const makeOrderApprovalCheck = Effect.gen(function* () {
  const { load, factsOf, isAsked, approvals } = yield* makeOrderReview

  return {
    missing: Effect.fnUntraced(function* ({ principal, tenantId, orderId }) {
      const scope = { principal, tenantId }
      const order = yield* load({ tenantId, orderId })

      if (order === undefined || !(yield* isAsked(scope, order))) return null

      const request = yield* approvals.getForSubject({
        ...scope,
        subjectType: OrderApprovalSubject.subjectType,
        subjectId: orderId,
      })

      if (request === null) return "missing"

      if (request.status !== "approved" || !standsFor(request, factsOf(order)))
        return request.status

      // Its approver may have taken it back since it was read; from here on nobody does (ADR-0276).
      return (yield* approvals.useDecision({ ...scope, requestId: request.id })) ? null : "pending"
    }),
  } satisfies OrderApprovalCheck
})

export const OrderApprovalCheckLive = Layer.effect(OrderApprovalCheck, makeOrderApprovalCheck)

/** Asks for the approval; confirming only reads it, so a refused confirmation leaves nothing behind. */
export const makeRequestOrderApproval = Effect.gen(function* () {
  const reaching = reachingCommand(yield* AuthorizationService)
  const { load, factsOf, isAsked, approvals, database } = yield* makeOrderReview

  return Effect.fn("SalesDocumentService.requestOrderApproval")(function* (
    input: Schema.Codec.Encoded<typeof RequestOrderApprovalInput>,
  ) {
    const { decoded, require } = yield* reaching(
      RequestOrderApprovalInput,
      SalesCapabilities.orderCreate,
    )(input)

    const { principal, tenantId, orderId } = decoded
    const scope = { principal, tenantId }

    // The order is held, so that a change cannot slip between what is read here and the request.
    return yield* database.withTransaction(
      Effect.gen(function* () {
        const order = yield* load(decoded, true)

        if (order === undefined)
          return yield* Effect.fail(new SalesOrderNotFound({ tenantId, orderId }))

        yield* require(order.legalEntityId)

        if (order.status !== "draft") {
          return yield* Effect.fail(
            new SalesOrderInvalidState({ tenantId, orderId, status: order.status }),
          )
        }

        const { amount, currency, discountPercent, priceBasis } = order
        const answer = { orderId, amount, currency, discountPercent, priceBasis }

        if (!(yield* isAsked(scope, order))) {
          return { ...answer, status: null } satisfies OrderApproval
        }

        const request = yield* approvals.submit({
          ...scope,
          subjectType: OrderApprovalSubject.subjectType,
          subjectId: orderId,
          ...factsOf(order),
          contributors: draftWriters(order),
          reason: `Order with a discount of up to ${discountPercent}%`,
        })

        return { ...answer, status: request.status } satisfies OrderApproval
      }),
      "sales.order.approval.atomic",
    )
  })
})
