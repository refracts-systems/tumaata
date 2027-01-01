import { and, eq, inArray, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { invoiceLines, invoices } from "../../../../db/schema/billing.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import { CurrencyReader, translateAmount } from "../../accounting/mod.ts"
import { LegalEntityDayService, todayOf } from "../../party/mod.ts"
import { CreditExposure, CreditRateMissing } from "../../sales/mod.ts"

/**
 * What a customer owes in a legal entity: the open amount of their invoices less the open amount of
 * their credit notes. It answers Sales' credit check without Sales reading Billing (ADR-0108), and
 * it needs no caller permission because it is part of the order confirmation policy.
 */
export const BillingCreditExposureLive = Layer.effect(
  CreditExposure,
  Effect.gen(function* () {
    const database = yield* Database
    const currencies = yield* CurrencyReader
    const days = yield* LegalEntityDayService

    const inBaseCurrency: CreditExposure["inBaseCurrency"] = Effect.fnUntraced(function* ({
      tenantId,
      legalEntityId,
      amounts,
    }) {
      const stated = new Set(amounts.flatMap(({ currency }) => currency ?? []))

      if (stated.size === 0) return amounts.map(({ amount }) => amount)

      const toCurrency = (yield* currencies.baseCurrencies(tenantId)).get(legalEntityId) ?? null

      const rates = new Map<string, string>()

      for (const fromCurrency of stated) {
        if (fromCurrency === toCurrency) {
          rates.set(fromCurrency, "1")
          continue
        }

        const found =
          toCurrency === null
            ? null
            : yield* currencies.latestRate({
                tenantId,
                fromCurrency,
                toCurrency,
                asOf: yield* todayOf(days, { tenantId, legalEntityId }),
              })

        if (found === null) {
          return yield* Effect.fail(new CreditRateMissing({ tenantId, fromCurrency, toCurrency }))
        }

        rates.set(fromCurrency, found.rate)
      }

      return amounts.map(({ amount, currency }) =>
        currency === null ? amount : translateAmount(amount, rates.get(currency)!),
      )
    })

    /** A return takes its units out of the order's value, so its credit leaves the invoiced net too. */
    const returnCredits = alias(invoices, "return_credits")
    const creditLines = alias(invoiceLines, "credit_lines")
    /** An invoice for many orders names the order on each line instead of on its head (BIL-MONTH-1). */
    const orderId = sql<string>`coalesce(${invoiceLines.orderId}, ${invoices.sourceId})`

    return {
      inBaseCurrency,
      receivableBalance: (input) =>
        database
          .query(
            (db) =>
              db
                .select({
                  balance: sql<string>`coalesce(sum(case when ${invoices.kind} = 'customer_invoice'
                    then ${invoices.openAmount} else -${invoices.openAmount} end), 0)::numeric(24,2)::text`,
                })
                .from(invoices)
                .where(
                  and(
                    eq(invoices.tenantId, input.tenantId),
                    eq(invoices.legalEntityId, input.legalEntityId),
                    eq(invoices.partyId, input.partyId),
                    inArray(invoices.kind, ["customer_invoice", "customer_credit_note"]),
                  ),
                ),
            "billing.credit_exposure",
          )
          .pipe(Effect.map((rows) => rows[0]?.balance ?? "0.00")),
      invoicedNet: (input) =>
        input.orderIds.length === 0
          ? Effect.succeed("0.00")
          : database
              .query(
                (db) =>
                  db
                    .select({
                      net: sql<string>`coalesce(sum(${invoiceLines.netAmount} - coalesce((
                        select sum(${creditLines.netAmount}) from ${invoiceLines} ${creditLines}
                        join ${invoices} ${returnCredits}
                          on ${returnCredits.tenantId} = ${creditLines.tenantId}
                          and ${returnCredits.id} = ${creditLines.invoiceId}
                        where ${creditLines.tenantId} = ${invoiceLines.tenantId}
                          and ${creditLines.sourceLineId} = ${invoiceLines.id}
                          and ${returnCredits.sourceType} = 'sales.customer_return'
                      ), 0)), 0)::numeric(24,2)::text`,
                    })
                    .from(invoices)
                    .innerJoin(
                      invoiceLines,
                      and(
                        eq(invoiceLines.tenantId, invoices.tenantId),
                        eq(invoiceLines.invoiceId, invoices.id),
                      ),
                    )
                    .where(
                      and(
                        eq(invoices.tenantId, input.tenantId),
                        eq(invoices.kind, "customer_invoice"),
                        inArray(invoices.sourceType, ["sales.order", "sales.customer"]),
                        inArray(orderId, [...input.orderIds]),
                      ),
                    ),
                "billing.credit_exposure.invoiced",
              )
              .pipe(Effect.map((rows) => rows[0]?.net ?? "0.00")),
    }
  }),
)
