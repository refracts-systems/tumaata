import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { InvoiceRenderForms, standardInvoiceForm } from "../../erp/modules/billing/mod.ts"

/** A company that published no form of its own. */
export const standardInvoiceForms = Layer.succeed(InvoiceRenderForms, {
  formOf: (_, snapshot) => Effect.succeed(standardInvoiceForm(snapshot)),
  imagesOf: () => Effect.succeed([]),
})
