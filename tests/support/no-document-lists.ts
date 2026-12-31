import * as Layer from "effect/Layer"

import { InvoiceListService } from "../../erp/modules/billing/mod.ts"
import { PurchaseLists } from "../../erp/modules/procurement/mod.ts"
import { SalesLists } from "../../erp/modules/sales/mod.ts"
import { PaymentList } from "../../erp/modules/settlement/mod.ts"
import { partial } from "./partial.ts"

/** For a test of routes that opens no list. */
export const noDocumentLists = Layer.mergeAll(
  Layer.succeed(
    SalesLists,
    partial<SalesLists>()({
      orders: partial<SalesLists["orders"]>()({}),
      quotations: partial<SalesLists["quotations"]>()({}),
      deliveries: partial<SalesLists["deliveries"]>()({}),
    }),
  ),
  Layer.succeed(
    PurchaseLists,
    partial<PurchaseLists>()({
      orders: partial<PurchaseLists["orders"]>()({}),
      receipts: partial<PurchaseLists["receipts"]>()({}),
    }),
  ),
  Layer.succeed(InvoiceListService, partial<InvoiceListService>()({})),
  Layer.succeed(PaymentList, partial<PaymentList>()({})),
)
