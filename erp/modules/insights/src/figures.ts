import * as Effect from "effect/Effect"

import {
  formatSignedMinor,
  requireSignedMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import { ExchangeRateService, GeneralLedgerService } from "../../accounting/mod.ts"
import { BillingService } from "../../billing/mod.ts"
import { SalesDocumentService } from "../../sales/mod.ts"
import { SettlementService } from "../../settlement/mod.ts"
import type { KpiName, KpisInput } from "./contract.ts"

export type EntityScope = Omit<typeof KpisInput.Type, "period">

/** The overdue amount of one side, in total and by party. */
export type Overdue = {
  readonly total: string
  readonly byParty: ReadonlyMap<string, string>
}

const minor = (value: string) => requireSignedMajorToMinor(value, 2)
const major = (value: bigint) => formatSignedMinor(value, 2)

const overdueOf = (buckets: {
  readonly days1To30: string
  readonly days31To60: string
  readonly days61To90: string
  readonly over90: string
}) =>
  major(
    [buckets.days1To30, buckets.days31To60, buckets.days61To90, buckets.over90].reduce(
      (sum, bucket) => sum + minor(bucket),
      0n,
    ),
  )

type Days = { readonly from: string; readonly to: string }

/** Each figure of a legal entity as its owner answers it. */
export const makeFigureReads = Effect.gen(function* () {
  const ledger = yield* GeneralLedgerService
  const billing = yield* BillingService
  const salesDocuments = yield* SalesDocumentService
  const settlement = yield* SettlementService
  const exchange = yield* ExchangeRateService

  const netSales = (scope: EntityScope, days: Days) =>
    billing.netSales({ ...scope, ...days }).pipe(Effect.map((sales) => sales.netSales))

  const overdue = (scope: EntityScope, side: "receivable" | "payable", asOf: string) =>
    settlement.aging({ ...scope, side, asOf }).pipe(
      Effect.map((report): Overdue => ({
        total: overdueOf(report.totals),
        byParty: new Map(report.rows.map((row) => [row.partyId, overdueOf(row)])),
      })),
    )

  const roleBalance = (scope: EntityScope, role: "cash" | "inventory", asOf: string) =>
    ledger.roleBalance({ ...scope, role, asOf }).pipe(Effect.map((balance) => balance.balance))

  const undelivered = (scope: EntityScope, asOf: string) =>
    salesDocuments
      .getUndeliveredOrders({ ...scope, asOf })
      .pipe(Effect.map((result) => ({ value: result.value, orders: result.orders })))

  /** One figure's amount for the period with the given first and last day. */
  const amount = (scope: EntityScope, kpi: KpiName, days: Days) => {
    switch (kpi) {
      case "netSales":
        return netSales(scope, days)
      case "receivableOverdue":
        return overdue(scope, "receivable", days.to).pipe(Effect.map((side) => side.total))
      case "payableOverdue":
        return overdue(scope, "payable", days.to).pipe(Effect.map((side) => side.total))
      case "cash":
        return roleBalance(scope, "cash", days.to)
      case "inventoryValue":
        return roleBalance(scope, "inventory", days.to)
      case "confirmedUndelivered":
        return undelivered(scope, days.to).pipe(Effect.map((orders) => orders.value))
    }
  }

  /** The entity's base currency; null when there is none or the caller may not read it. */
  const currency = ({ legalEntityId, ...scope }: EntityScope) =>
    exchange.legalEntityCurrencies({ ...scope, legalEntityIds: [legalEntityId] }).pipe(
      Effect.map((currencies) => currencies.get(legalEntityId) ?? null),
      Effect.catchTag("AuthorizationDenied", () => Effect.succeed(null)),
    )

  return { netSales, overdue, roleBalance, undelivered, amount, currency }
})

export type FigureReads = Effect.Success<typeof makeFigureReads>
