import * as Layer from "effect/Layer"
import type { Sql } from "postgres"

import { AccountingFiscalCalendarLive } from "../../erp/modules/accounting/mod.ts"
import { StockConditionsLive } from "../../erp/modules/inventory/mod.ts"
import { ProductCategoriesLive } from "../../erp/modules/product/mod.ts"
import { QualityLive, QualityStockPortsLive, RecallsLive } from "../../extensions/quality/mod.ts"
import { Database } from "../../framework/foundation/mod.ts"
import { NumberingLive } from "../../framework/modules/numbering/mod.ts"
import { makePostgresDatabase } from "../../framework/platform/mod.ts"
import { erpChainLayers } from "./erp-layers.ts"

/** The modules of a chain test with Quality on top, and its answers to Inventory. */
export const qualityChainLayers = (client: Sql, grants: Parameters<typeof erpChainLayers>[1]) => {
  const database = Layer.succeed(Database, makePostgresDatabase(client))

  const numbering = NumberingLive.pipe(
    Layer.provideMerge(
      Layer.merge(database, AccountingFiscalCalendarLive.pipe(Layer.provide(database))),
    ),
  )

  const categories = ProductCategoriesLive.pipe(Layer.provide(database))
  const ports = QualityStockPortsLive.pipe(Layer.provide(Layer.merge(numbering, categories)))

  return Layer.merge(QualityLive, RecallsLive).pipe(
    Layer.provide(categories),
    Layer.provideMerge(StockConditionsLive.pipe(Layer.provide(ports))),
    Layer.provideMerge(erpChainLayers(client, grants).pipe(Layer.provide(ports))),
  )
}
