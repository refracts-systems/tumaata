import { and, eq } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { partyPaymentTerms, paymentTerms } from "../../../../db/schema/settlement.ts"
import { Database } from "../../../../framework/foundation/mod.ts"

/** Composed by the runtime. The authorized order confirmation or bill supplies its tenant and Party. */
const makeTermsReader = Effect.fnUntraced(function* (side: "receivable" | "payable") {
  const database = yield* Database

  return {
    read: Effect.fn(`Settlement.read_${side}_terms`)(function* (tenantId: string, partyId: string) {
      const [term] = yield* database.transaction(
        (tx) =>
          tx
            .select({
              termId: paymentTerms.id,
              name: paymentTerms.name,
              netDays: paymentTerms.netDays,
            })
            .from(partyPaymentTerms)
            .innerJoin(
              paymentTerms,
              and(
                eq(paymentTerms.tenantId, partyPaymentTerms.tenantId),
                eq(paymentTerms.id, partyPaymentTerms.paymentTermId),
              ),
            )
            .where(
              and(
                eq(partyPaymentTerms.tenantId, tenantId),
                eq(partyPaymentTerms.partyId, partyId),
                eq(partyPaymentTerms.side, side),
              ),
            )
            .for("share"),
        `settlement.${side}_terms.read`,
      )

      return term ?? { termId: null, name: null, netDays: 0 }
    }),
  }
})

type TermsReader = Effect.Success<ReturnType<typeof makeTermsReader>>

export const ReceivableTermsReader = Context.Service<TermsReader>(
  "tumaata/Settlement/ReceivableTermsReader",
)

export const ReceivableTermsReaderLive = Layer.effect(
  ReceivableTermsReader,
  makeTermsReader("receivable"),
)

/** The same for what the tenant owes a supplier. */
export const PayableTermsReader = Context.Service<TermsReader>(
  "tumaata/Settlement/PayableTermsReader",
)

export const PayableTermsReaderLive = Layer.effect(PayableTermsReader, makeTermsReader("payable"))
