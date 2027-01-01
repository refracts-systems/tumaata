import * as Layer from "effect/Layer"

import { JournalList } from "../../erp/modules/accounting/mod.ts"
import { CreditNoteLists, InvoiceListService } from "../../erp/modules/billing/mod.ts"
import { StockLists } from "../../erp/modules/inventory/mod.ts"
import { SupplierList } from "../../erp/modules/party/mod.ts"
import { PurchaseLists } from "../../erp/modules/procurement/mod.ts"
import { ProductList } from "../../erp/modules/product/mod.ts"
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
      returns: partial<SalesLists["returns"]>()({}),
      customers: partial<SalesLists["customers"]>()({}),
    }),
  ),
  Layer.succeed(
    PurchaseLists,
    partial<PurchaseLists>()({
      orders: partial<PurchaseLists["orders"]>()({}),
      receipts: partial<PurchaseLists["receipts"]>()({}),
      returns: partial<PurchaseLists["returns"]>()({}),
    }),
  ),
  Layer.succeed(InvoiceListService, partial<InvoiceListService>()({})),
  Layer.succeed(
    CreditNoteLists,
    partial<CreditNoteLists>()({
      customer: partial<CreditNoteLists["customer"]>()({}),
      supplier: partial<CreditNoteLists["supplier"]>()({}),
    }),
  ),
  Layer.succeed(PaymentList, partial<PaymentList>()({})),
  Layer.succeed(JournalList, partial<JournalList>()({})),
  Layer.succeed(SupplierList, partial<SupplierList>()({})),
  Layer.succeed(ProductList, partial<ProductList>()({})),
  Layer.succeed(
    StockLists,
    partial<StockLists>()({
      stock: partial<StockLists["stock"]>()({}),
      movements: partial<StockLists["movements"]>()({}),
    }),
  ),
)
