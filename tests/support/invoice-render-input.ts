import type * as Schema from "effect/Schema"

import {
  type InvoiceDocumentSnapshot,
  makeInvoiceRenderInput,
  standardInvoiceForm,
} from "../../erp/modules/billing/mod.ts"
import { typstRendererVersion } from "../../framework/platform/mod.ts"

/** What staging the render of an issued invoice in the standard form takes, from its snapshot. */
export const buildInvoiceRenderInput = (
  snapshot: Schema.Schema.Type<typeof InvoiceDocumentSnapshot>,
) =>
  makeInvoiceRenderInput(snapshot, standardInvoiceForm(snapshot), {
    rendererVersion: typstRendererVersion,
    correlationId: "invoice-posting-under-render",
  })
