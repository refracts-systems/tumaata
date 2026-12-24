import { and, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  type ArrivedStock,
  InspectionClaims,
  StockArrivalCheck,
  type StockIdentity,
} from "../../../erp/modules/inventory/mod.ts"
import { ProductCategories } from "../../../erp/modules/product/mod.ts"
import { Database, omitUndefined, uuidv7 } from "../../../framework/foundation/mod.ts"
import { NumberingService } from "../../../framework/modules/numbering/mod.ts"
import { inspections } from "../db/schema.ts"
import type { RuleTerms } from "./contract.ts"
import { makeRuleStore } from "./rules.ts"
import { historyOf, levelOf } from "./sampling.ts"
import { INSPECTION_TYPE, makeInspectionStore, undecided } from "./store.ts"
import { makeSupplierRecords } from "./supplier-records.ts"

const reason = "Inspection on receipt"

type ArrivedLine = ArrivedStock["lines"][number]

/** Opens an inspection for each received item whose rule asks for one (QC-ARR-1, QC-LEVEL-1). */
const ArrivalsLive = Layer.effect(
  StockArrivalCheck,
  Effect.gen(function* () {
    const database = yield* Database
    const store = makeInspectionStore(database, yield* NumberingService)
    const ruleStore = makeRuleStore(database, yield* ProductCategories)
    const records = makeSupplierRecords(database)

    /** The level of the supplier's goods, and whether this arrival passes without a look. */
    const levelFor = Effect.fnUntraced(function* (
      { tenantId, supplierPartyId }: Omit<ArrivedStock, "lines">,
      itemId: string,
      { supplierLevels }: RuleTerms,
    ) {
      if (supplierPartyId === undefined || supplierLevels === null) {
        return { level: "normal" as const, skips: false }
      }

      const pair = { tenantId, itemId, supplierPartyId }
      const passed = yield* records.verdicts(pair, historyOf(supplierLevels))
      const level = levelOf(supplierLevels, passed)

      if (level !== "relaxed") return { level, skips: false }

      const skipped = yield* records.skippedInARow(pair)

      return { level, skips: skipped + 1 < supplierLevels.relaxed!.inspectOneIn }
    })

    const inspect = Effect.fnUntraced(function* (
      { principal, ...arrived }: Omit<ArrivedStock, "lines">,
      { itemId, quantity, identity }: ArrivedLine,
      rule: RuleTerms,
    ) {
      const { supplierPartyId, source, ...place } = arrived
      const { level, skips } = yield* levelFor({ principal, ...arrived }, itemId, rule)

      if (skips && supplierPartyId !== undefined) {
        yield* records.skip({
          ...place,
          itemId,
          quantity,
          supplierPartyId,
          sourceType: source.type,
          sourceId: source.id,
          receivedBy: principal.userAccountId,
        })

        return []
      }

      const { id } = yield* store.create(
        {
          ...arrived,
          ...omitUndefined({ identity }),
          id: uuidv7(),
          itemId,
          quantity,
          level,
          reason,
          openedBy: principal.userAccountId,
        },
        rule,
      )

      return [{ itemId, to: "inspection" as const, reason, source: { type: INSPECTION_TYPE, id } }]
    })

    return Effect.fn("Quality.inspectArrivals")(function* ({ lines, ...arrived }) {
      // Locked, so two arrivals from one supplier are counted one after the other.
      const rules = yield* ruleStore.appliedTo(
        arrived.tenantId,
        lines.map(({ itemId }) => itemId),
        true,
      )

      const held = yield* Effect.forEach(lines, (line) => {
        const rule = rules.get(line.itemId)?.rule

        return rule?.onReceipt === true ? inspect(arrived, line, rule) : Effect.succeed([])
      })

      return held.flat()
    })
  }),
)

/** The units of every inspection that is not decided. */
const ClaimsLive = Layer.succeed(InspectionClaims, async (tx, { tenantId, itemId }) => {
  const waiting = await tx
    .select({
      warehouseId: inspections.warehouseId,
      quantity: inspections.quantity,
      identity: inspections.identity,
    })
    .from(inspections)
    .where(and(eq(inspections.tenantId, tenantId), eq(inspections.itemId, itemId), undecided))

  return waiting.map(({ identity, ...units }) => ({
    ...units,
    // SAFETY: the column is written only from a validated StockIdentity.
    ...omitUndefined({
      identity: (identity ?? undefined) as typeof StockIdentity.Type | undefined,
    }),
  }))
})

/** What Inventory asks the quality module, in Inventory's own transactions. */
export const QualityStockPortsLive = Layer.mergeAll(ArrivalsLive, ClaimsLive)
