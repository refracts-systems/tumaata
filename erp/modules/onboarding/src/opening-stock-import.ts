import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { CalendarDate, uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  type OpeningStockProblem,
  StockIdentity,
  type StockKeepingServiceContract,
} from "../../inventory/mod.ts"
import type { ImportRowError } from "./contract.ts"
import {
  codeErrors,
  type FileLayout,
  normalizedAmount,
  requiredTextErrors,
  rowError,
} from "./import-file.ts"
import { decodeRows, type ImportScope, planEach } from "./import-plan.ts"
import type { StoredImportRow } from "./store.ts"

/** The only mapping revision so far: fixed headers, named by the code that reads them. */
export const OpeningStockMappingRevision = "opening-stock-csv-v1"

export const OpeningStockRowFields = Schema.Struct({
  warehouse: Schema.String,
  sku: Schema.String,
  quantity: Schema.String,
  sourceValue: Schema.String,
  cutoffDate: CalendarDate,
  lots: Schema.NullOr(Schema.String),
  serials: Schema.NullOr(Schema.String),
})

export type OpeningStockRowFields = Schema.Schema.Type<typeof OpeningStockRowFields>

const isDate = Schema.is(CalendarDate)
const isIdentity = Schema.is(StockIdentity)
const isPosition = (value: string) => /^\d{1,18}$/.test(value) && /[1-9]/.test(value)

const listOf = (cell: string) =>
  cell
    .split(";")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")

/** `LOT-A=10@2027-01-31`: the code, its quantity, and its expiry date when it has one. */
const lotOf = (entry: string) => {
  const [, code = "", quantity = "", expiry] =
    /^([^=]+)=(\d+)(?:@(\d{4}-\d{2}-\d{2}))?$/.exec(entry) ?? []

  const lot = { code: code.trim(), quantity }

  return expiry === undefined ? lot : { ...lot, expiry }
}

/** The lots or serials of a row; undefined when it names none, null when they cannot be read. */
const identityOf = (lots: string, serials: string) => {
  if (lots === "" && serials === "") return undefined

  if (lots !== "" && serials !== "") return null
  const identity = lots === "" ? { serials: listOf(serials) } : { lots: listOf(lots).map(lotOf) }

  return isIdentity(identity) ? identity : null
}

const errorUnless = (valid: boolean, error: ImportRowError) => (valid ? [] : [error])

/**
 * Mapping revision `opening-stock-csv-v1`: `source_id`, `warehouse` (its exact name), `sku`,
 * `quantity`, `value` (the total in the currency of the ledger, not a unit cost), `cutoff_date`,
 * and for a tracked item `lots` (`LOT-A=10@2027-01-31;LOT-B=5`) or `serials` (`S1;S2`).
 */
export const OpeningStockLayout: FileLayout<OpeningStockRowFields> = {
  requiredColumns: ["warehouse", "sku", "quantity", "value", "cutoff_date"],
  read: (cell) => {
    const sku = cell("sku").toUpperCase()
    const quantity = cell("quantity")
    const sourceValue = normalizedAmount(cell("value"))
    const cutoffDate = cell("cutoff_date")
    const lots = cell("lots")
    const serials = cell("serials")

    const errors = [
      ...requiredTextErrors("warehouse", "name of the warehouse", cell),
      ...codeErrors("sku", "SKU", sku),
      ...errorUnless(
        isPosition(quantity),
        rowError("quantity", "quantity_invalid", "The quantity must be a whole number above zero."),
      ),
      ...errorUnless(
        sourceValue !== undefined,
        rowError(
          "value",
          "amount_invalid",
          "The value must be in digits with at most two decimals after a point.",
        ),
      ),
      ...errorUnless(
        isDate(cutoffDate),
        rowError("cutoff_date", "date_invalid", "The cutover must be a YYYY-MM-DD date."),
      ),
      ...errorUnless(
        identityOf(lots, serials) !== null,
        rowError(
          lots === "" ? "serials" : "lots",
          "identity_invalid",
          "Write lots as LOT-A=10@2027-01-31;LOT-B=5, or serials as S1;S2, and not both.",
        ),
      ),
    ]

    return {
      errors,
      fields:
        errors.length === 0 && sourceValue !== undefined
          ? {
              warehouse: cell("warehouse"),
              sku,
              quantity: BigInt(quantity).toString(),
              sourceValue,
              cutoffDate,
              lots: lots === "" ? null : lots,
              serials: serials === "" ? null : serials,
            }
          : undefined,
    }
  },
  unique: {
    valueOf: (cell) => {
      const key = [cell("warehouse"), cell("sku").toUpperCase()]

      return key.includes("") ? "" : JSON.stringify(key)
    },
    error: rowError(
      "sku",
      "position_duplicate",
      "The warehouse has this item more than once in the file. Put its lots in one row.",
    ),
  },
}

const problemErrors = {
  warehouse_unknown: rowError(
    "warehouse",
    "warehouse_unknown",
    "No warehouse you may load into has exactly this name.",
  ),
  item_unknown: rowError("sku", "item_unknown", "No stock item has this SKU."),
  identity_invalid: rowError(
    "lots",
    "identity_mismatch",
    "A tracked item needs lots or serials that add up to the quantity, and another item takes none.",
  ),
  already_loaded: rowError(
    "sku",
    "position_taken",
    "The opening stock of this item in this warehouse was already loaded.",
  ),
} as const satisfies Record<OpeningStockProblem, ImportRowError>

/** Loads each position through Inventory, which posts it against migration clearing. */
export const planOpeningStock = Effect.fn("Onboarding.planOpeningStock")(function* (
  stock: StockKeepingServiceContract,
  { principal, tenantId }: ImportScope,
  stored: ReadonlyArray<StoredImportRow>,
) {
  const rows = yield* decodeRows(OpeningStockRowFields, stored)

  const lines = rows.map(({ fields: { warehouse, sku, quantity, lots, serials } }) => {
    const identity = identityOf(lots ?? "", serials ?? "") ?? undefined

    return identity === undefined
      ? { warehouse, sku, quantity }
      : { warehouse, sku, quantity, identity }
  })

  const checked = yield* stock.checkOpeningStock({ principal, tenantId, lines })
  const placeOf = new Map(rows.map(({ fields }, index) => [fields, index]))

  return planEach(rows, (fields) => {
    const index = placeOf.get(fields)!
    const found = checked[index]!

    if ("problem" in found) return [problemErrors[found.problem]]

    const { itemId, warehouseId } = found
    const { quantity, sourceValue, cutoffDate } = fields
    const identity = lines[index]!.identity

    const line = {
      itemId,
      quantity,
      sourceValue,
      tracking: "none" as const,
      // The file has no column for them: a source settles both before its cutover (ADR-0118).
      reservedQuantity: "0",
      inTransitQuantity: "0",
    }

    return stock
      .loadOpeningStock({
        principal,
        tenantId,
        warehouseId,
        openingId: uuidv7(),
        cutoffDate,
        lines: [identity === undefined ? line : { ...line, identity }],
      })
      .pipe(Effect.map((load) => load.lines[0]!.movementId))
  })
})
