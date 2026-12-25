import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { BillingService } from "../../billing/mod.ts"
import { ExchangeRateService } from "../../accounting/mod.ts"
import {
  formatSignedMinor,
  requireExactMajorToMinor,
  requireSignedMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { type CustomerObligations, SalesDocumentService } from "../../sales/mod.ts"
import { SettlementService, summarizeAdvances } from "../../settlement/mod.ts"
import { type CustomerPosition, CustomerPositionInput } from "./contract.ts"

type Order = (typeof CustomerObligations.Type)["orders"][number]

type Line = Order["lines"][number]

type Position = CustomerPosition["orders"][number]

const linesPerRead = 5000

const minor = (value: string) => requireExactMajorToMinor(value, 2)

const major = (value: bigint) => formatSignedMinor(value, 2)

const worth = (lines: ReadonlyArray<Line>, units: (line: Line) => bigint) =>
  major(lines.reduce((sum, line) => sum + minor(line.unitPrice) * units(line), 0n))

const positive = (units: bigint) => (units > 0n ? units : 0n)

/** Null where the owner of the fact does not let the caller read it. */
const orHidden = <A, E, R>(effect: Effect.Effect<A, E | AuthorizationDenied, R>) =>
  effect.pipe(
    Effect.map((value): A | null => value),
    Effect.catchTag("AuthorizationDenied", () => Effect.succeed(null)),
  )

/**
 * What one order still owes, from its units and what Billing has invoiced of them. Units that were
 * invoiced and are not charged any more are owed to the customer as a credit note.
 */
export const positionOf = (
  { orderId, number, currency, lines }: Order,
  billed: ReadonlyMap<string, bigint> | null,
  advances: Position["advances"],
): Position => {
  const uninvoiced = ({ orderLineId, chargeable }: Line) =>
    BigInt(chargeable) - (billed?.get(orderLineId) ?? 0n)

  return {
    orderId,
    number,
    currency,
    toDeliver: worth(lines, ({ toDeliver }) => BigInt(toDeliver)),
    toProve: worth(lines, ({ toProve }) => BigInt(toProve)),
    toInvoice: billed === null ? null : worth(lines, (line) => positive(uninvoiced(line))),
    toCredit: billed === null ? null : worth(lines, (line) => positive(-uninvoiced(line))),
    advances,
    lines: lines.map(({ chargeable: _chargeable, ...line }) => line),
  }
}

/** Whether anybody still has to do something for an order. */
const isOpen = ({ toDeliver, toProve, toInvoice, toCredit, advances, lines }: Position) =>
  [toDeliver, toProve, toInvoice, toCredit, advances?.waiting].some(
    (amount) => amount !== undefined && amount !== null && minor(amount) > 0n,
  ) || lines.some(({ toDeliver: units, unresolved }) => units !== "0" || unresolved !== "0")

/** Where a customer stands: goods and money, each from the module that owns it (ADR-0228). */
export const makeCustomerPosition = Effect.gen(function* () {
  const sales = yield* SalesDocumentService
  const billing = yield* BillingService
  const settlement = yield* SettlementService
  const currencies = yield* ExchangeRateService

  type Owned = Pick<
    Schema.Schema.Type<typeof CustomerPositionInput>,
    "principal" | "tenantId" | "legalEntityId"
  >

  const billedOf = Effect.fnUntraced(function* (scope: Owned, orders: ReadonlyArray<Order>) {
    const { principal, tenantId } = scope
    const lineIds = orders.flatMap(({ lines }) => lines.map(({ orderLineId }) => orderLineId))

    const reads = yield* Effect.forEach(
      Array.from({ length: Math.ceil(lineIds.length / linesPerRead) }, (_, part) =>
        lineIds.slice(part * linesPerRead, (part + 1) * linesPerRead),
      ),
      (sourceLineIds) =>
        billing.billedQuantities({ principal, tenantId, side: "receivable", sourceLineIds }),
    )

    return new Map(reads.flat().map((row) => [row.sourceLineId, BigInt(row.quantity)]))
  })

  /** What was asked for an order before its invoice, and what of it has not come in. */
  const advancesOf = Effect.fnUntraced(function* (
    scope: Owned,
    { orderId, advanceRequests }: Order,
  ) {
    const payments = yield* settlement.listPayments({
      ...scope,
      sourceId: orderId,
      purpose: "advance",
      limit: 200,
    })

    const { requests, requested } = summarizeAdvances(orderId, advanceRequests, payments)
    const received = requests.reduce((sum, request) => sum + minor(request.received), 0n)
    const unmet = requests.find((request) => minor(request.received) < minor(request.amount))

    return {
      requested,
      waiting: major(minor(requested) - received),
      dueOn: unmet?.dueOn ?? null,
    }
  })

  /** The open documents of the party, what is held for it, and the balance of both. */
  const moneyOf = Effect.fnUntraced(function* (scope: Owned, partyId: string, asOf: string) {
    const of = { ...scope, partyId }
    const documents = yield* billing.listOpenItems({ ...of, side: "receivable", asOf })
    const { totals } = yield* settlement.aging({ ...of, side: "receivable", asOf })

    const held = yield* settlement.listPayments({
      ...of,
      direction: "incoming",
      unused: true,
      limit: 200,
    })

    const advances = held.reduce(
      (sum, payment) =>
        payment.purpose === "advance" ? sum + minor(payment.unallocatedAmount) : sum,
      0n,
    )

    const { current, days1To30, days31To60, days61To90, over90, unapplied, total } = totals

    const overdue = [days1To30, days31To60, days61To90, over90].reduce(
      (sum, amount) => sum + minor(amount),
      0n,
    )

    return {
      notDue: current,
      overdue: major(overdue),
      unapplied,
      advances: major(-advances),
      balance: major(requireSignedMajorToMinor(total, 2) - advances),
      documents: documents.map(({ partyId: _party, ...document }) => document),
      unused: held.map(({ id, number, purpose, paymentDate, unallocatedAmount, source }) => ({
        paymentId: id,
        number,
        purpose,
        paymentDate,
        left: unallocatedAmount,
        orderId: source?.id ?? null,
      })),
    }
  })

  return Effect.fn("DocumentsService.customerPosition")(function* (
    input: Schema.Codec.Encoded<typeof CustomerPositionInput>,
  ) {
    const { customerId, asOf, ...scope } =
      yield* Schema.decodeUnknownEffect(CustomerPositionInput)(input)

    const { legalEntityId, ...caller } = scope
    const obligations = yield* sales.listCustomerObligations({ ...scope, customerId })
    const billed = yield* orHidden(billedOf(scope, obligations.orders))

    const orders = yield* Effect.forEach(obligations.orders, (order) =>
      Effect.map(
        order.advanceRequests.length === 0
          ? Effect.succeed(null)
          : orHidden(advancesOf(scope, order)),
        (advances) => positionOf(order, billed, advances),
      ),
    )

    const own = yield* orHidden(
      currencies.legalEntityCurrencies({ ...caller, legalEntityIds: [legalEntityId] }),
    )

    const { partyId } = obligations

    return {
      customerId,
      partyId,
      legalEntityId,
      asOf,
      currency: own?.get(legalEntityId) ?? null,
      orders: orders.filter(isOpen),
      returns: obligations.returns,
      money: partyId === null ? null : yield* orHidden(moneyOf(scope, partyId, asOf)),
    } satisfies CustomerPosition
  })
})
