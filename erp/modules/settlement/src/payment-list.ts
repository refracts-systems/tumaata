import { sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { numberText } from "../../../../db/schema/common.ts"
import { payments } from "../../../../db/schema/settlement.ts"
import { CalendarDate, FinancialMajorAmount } from "../../../../framework/foundation/mod.ts"
import {
  type DocumentList,
  listPage,
  documentList,
} from "../../../../framework/modules/list-filters/mod.ts"
import { SettlementCapabilities } from "./capabilities.ts"
import { PaymentDirection, PaymentPurpose } from "./contract.ts"

const Uuid = Schema.String.check(Schema.isUUID())

export const ListedPayment = Schema.Struct({
  id: Uuid,
  number: Schema.String,
  direction: PaymentDirection,
  purpose: PaymentPurpose,
  partyId: Uuid,
  paymentDate: CalendarDate,
  amount: FinancialMajorAmount,
  /** What no document has used yet. */
  unallocatedAmount: FinancialMajorAmount,
})

export const PaymentPage = listPage(ListedPayment.fields)

/** The payments of one legal entity, in and out, the newest first (SET-LIST-1). */
export type PaymentList = DocumentList<Schema.Schema.Type<typeof ListedPayment>>

export const PaymentList = Context.Service<PaymentList>("tumaata/PaymentList")

export const PaymentListLive = Layer.effect(
  PaymentList,
  documentList({
    name: "settlement.payment_list",
    read: SettlementCapabilities.reportRead,
    documents: {
      table: payments,
      id: payments.id,
      tenantId: payments.tenantId,
      legalEntityId: payments.legalEntityId,
    },
    newest: { column: payments.paymentDate },
    search: numberText(payments),
    fields: {
      party: { kind: "reference", target: "party.party", column: payments.partyId },
      direction: {
        kind: "choice",
        options: {
          incoming: sql`${payments.direction} = 'incoming'`,
          outgoing: sql`${payments.direction} = 'outgoing'`,
        },
      },
      purpose: {
        kind: "choice",
        options: {
          settlement: sql`${payments.purpose} = 'settlement'`,
          advance: sql`${payments.purpose} = 'advance'`,
          refund: sql`${payments.purpose} = 'refund'`,
        },
      },
      payment_date: { kind: "date", column: payments.paymentDate },
      amount: { kind: "money", column: payments.amount },
      unallocated_amount: { kind: "money", column: payments.unallocatedAmount },
      allocation: {
        kind: "choice",
        options: {
          rest: sql`${payments.unallocatedAmount} > 0`,
          used: sql`${payments.unallocatedAmount} = 0`,
        },
      },
    },
    ranked: { party: payments.partyId },
    page: (db, { where, orderBy, limit, position }) =>
      db
        .select({
          document: {
            id: payments.id,
            number: payments.number,
            direction: payments.direction,
            purpose: payments.purpose,
            partyId: payments.partyId,
            paymentDate: payments.paymentDate,
            amount: payments.amount,
            unallocatedAmount: payments.unallocatedAmount,
          },
          position,
        })
        .from(payments)
        .where(where)
        .orderBy(...orderBy)
        .limit(limit),
  }),
)
