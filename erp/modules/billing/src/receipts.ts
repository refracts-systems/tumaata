import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { Database } from "../../../../framework/foundation/mod.ts"
import { ApprovalService } from "../../../../framework/modules/approvals/mod.ts"
import { GeneralLedgerService } from "../../accounting/mod.ts"
import { OrderReceiptsReader, ReceiptFollowUp } from "../../procurement/mod.ts"
import { makeBillHolds } from "./bill-holds.ts"
import { makeMissingGoods } from "./missing-goods.ts"

/**
 * Procurement tells Billing about a receipt. Billing takes back what was decided while the goods were missing,
 * and ends the holds that the receipt answers.
 */
export const BillingFollowsReceiptsLive = Layer.effect(
  ReceiptFollowUp,
  Effect.gen(function* () {
    const database = yield* Database
    const approvals = yield* ApprovalService
    const receipts = yield* OrderReceiptsReader
    const holds = makeBillHolds(database, approvals, receipts)

    const missingGoods = makeMissingGoods(
      database,
      approvals,
      receipts,
      yield* GeneralLedgerService,
    )

    return ({ principal, tenantId, purchaseOrderIds, receiptDate }) =>
      Effect.gen(function* () {
        const scope = { principal, tenantId }

        for (const purchaseOrderId of purchaseOrderIds.toSorted()) {
          yield* missingGoods.review(scope, purchaseOrderId, "arrival", receiptDate)
        }

        yield* holds.review(scope, purchaseOrderIds, "arrival")
      }).pipe(
        // The receipt was decoded, and its own value was posted on this day in this ledger just now.
        Effect.catchTags({
          AccountNotFound: Effect.die,
          AccountingLegalEntityNotFound: Effect.die,
          AccountingPeriodNotOpen: Effect.die,
          FinancialEngineActivated: Effect.die,
          InvalidJournalLine: Effect.die,
          JournalIdempotencyConflict: Effect.die,
          MigrationSignedOff: Effect.die,
          PostingRuleNotFound: Effect.die,
          SchemaError: Effect.die,
          UnbalancedJournal: Effect.die,
        }),
      )
  }),
)
