import * as Layer from "effect/Layer"

import {
  IndonesianChartTemplatesLive,
  IndonesianIdentifierSchemesLive,
  LocalizationIdLive,
} from "./src/layers.ts"
import { TaxInvoicesLive } from "./src/tax-invoices.ts"
import { UnitCodesLive } from "./src/unit-codes.ts"
import { WithholdingsLive } from "./src/withholdings.ts"

/** What the composition root installs (ADR-0309). */
export const LocalizationIdRuntime = {
  services: Layer.mergeAll(LocalizationIdLive, TaxInvoicesLive, UnitCodesLive, WithholdingsLive),
  contributions: Layer.merge(IndonesianChartTemplatesLive, IndonesianIdentifierSchemesLive),
}
