import { and, eq, inArray, type SQL, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  items,
  itemSearchText,
  movements,
  stockBalances,
  warehouses,
} from "../../../../db/schema/inventory.ts"
import { InstantString, Uuid, wordsMatch } from "../../../../framework/foundation/mod.ts"
import {
  documentList,
  type DocumentList,
  listPage,
  type ListScope,
} from "../../../../framework/modules/list-filters/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import { StockMovementKind } from "./contract.ts"

const Units = Schema.String.check(Schema.isPattern(/^-?\d+$/))

/** One item, over the warehouses of the legal entity that the reader may see. */
export const ListedStock = Schema.Struct({
  id: Uuid,
  sku: Schema.String,
  name: Schema.String,
  unitOfMeasure: Schema.String,
  tracking: Schema.Literals(["none", "lot", "serial"]),
  onHand: Units,
  /** Promised to somebody. */
  reserved: Units,
  /** In inspection or blocked. */
  held: Units,
  /** On hand, and neither held nor promised. */
  free: Units,
  /** How many warehouses have some of it. */
  warehouses: Schema.Int,
})

export const StockPage = listPage(ListedStock.fields)

export const ListedMovement = Schema.Struct({
  id: Uuid,
  warehouseId: Uuid,
  warehouseName: Schema.String,
  itemId: Uuid,
  sku: Schema.String,
  itemName: Schema.String,
  kind: StockMovementKind,
  condition: Schema.Literals(["available", "inspection", "blocked"]),
  /** Above zero when it came in or was promised. */
  quantity: Units,
  /** Why somebody corrected the stock. */
  reason: Schema.NullOr(Schema.String),
  movedAt: InstantString,
})

export const MovementPage = listPage(ListedMovement.fields)

/** The stock of one legal entity, and how it moved (INV-LIST-1, INV-LIST-2). */
export interface StockLists {
  readonly stock: DocumentList<Schema.Schema.Type<typeof ListedStock>>
  readonly movements: DocumentList<Schema.Schema.Type<typeof ListedMovement>>
}

export const StockLists = Context.Service<StockLists>("tumaata/StockLists")

/** The warehouses of the legal entity that the reader may see. */
const reached = ({ tenantId, legalEntityId, within }: ListScope) =>
  and(
    eq(warehouses.tenantId, tenantId),
    eq(warehouses.legalEntityId, legalEntityId),
    within(warehouses),
  )!

const ofWarehouse = and(
  eq(warehouses.tenantId, stockBalances.tenantId),
  eq(warehouses.id, stockBalances.warehouseId),
)!

/** The item has a balance in one of those warehouses that fits. */
const inStock = (scope: ListScope, fits: SQL = sql`true`) =>
  sql`exists (
    select from ${stockBalances} inner join ${warehouses} on ${ofWarehouse}
    where ${stockBalances.tenantId} = ${items.tenantId}
      and ${stockBalances.itemId} = ${items.id}
      and ${reached(scope)} and ${fits}
  )`

const held = sql`(${stockBalances.inspection} + ${stockBalances.blocked})`

const free = sql`${stockBalances.onHand} - ${stockBalances.reserved} - ${held}`

const units = (amount: SQL) => sql<string>`sum(${amount})::text`

const stockList = documentList({
  name: "inventory.stock_list",
  read: InventoryCapabilities.stockRead,
  limitedTo: "warehouse",
  documents: { table: items, id: items.id, tenantId: items.tenantId },
  // An item that no warehouse here ever had is not in the list; one that ran out is.
  only: (scope) => inStock(scope),
  order: { named: items.name },
  search: itemSearchText(items),
  fields: (scope) =>
    Effect.succeed({
      item: { kind: "reference", target: "product.product", column: items.id },
      warehouse: {
        kind: "reference",
        target: "inventory.warehouse",
        column: stockBalances.warehouseId,
        beside: (reference) => inStock(scope, reference),
      },
      // "Has no value" is an item that ran out everywhere.
      stock: {
        kind: "choice",
        nullable: true,
        options: {
          free: sql`${free} > 0`,
          reserved: sql`${stockBalances.reserved} > 0`,
          held: sql`${held} > 0`,
        },
        beside: (options) => inStock(scope, sql`(${options})`),
      },
      tracking: {
        kind: "choice",
        options: {
          none: sql`${items.tracking} = 'none'`,
          lot: sql`${items.tracking} = 'lot'`,
          serial: sql`${items.tracking} = 'serial'`,
        },
      },
    }),
  ranked: {},
  page: async (db, { scope, where, orderBy, limit, position }) => {
    const rows = await db
      .select({
        document: {
          id: items.id,
          sku: items.sku,
          name: items.name,
          unitOfMeasure: items.unitOfMeasure,
          tracking: items.tracking,
        },
        position,
      })
      .from(items)
      .where(where)
      .orderBy(...orderBy)
      .limit(limit)

    if (rows.length === 0) return []

    const totals = await db
      .select({
        itemId: stockBalances.itemId,
        onHand: units(sql`${stockBalances.onHand}`),
        reserved: units(sql`${stockBalances.reserved}`),
        held: units(held),
        free: units(free),
        warehouses: sql<number>`(count(*) filter (where ${stockBalances.onHand} > 0))::int`,
      })
      .from(stockBalances)
      .innerJoin(warehouses, ofWarehouse)
      .where(
        and(
          eq(stockBalances.tenantId, scope.tenantId),
          inArray(
            stockBalances.itemId,
            rows.map(({ document }) => document.id),
          ),
          reached(scope),
        ),
      )
      .groupBy(stockBalances.itemId)

    const byItem = new Map(totals.map(({ itemId, ...total }) => [itemId, total]))
    const none = { onHand: "0", reserved: "0", held: "0", free: "0", warehouses: 0 }

    return rows.map(({ document, position: at }) => ({
      position: at,
      document: { ...document, ...(byItem.get(document.id) ?? none) },
    }))
  },
})

const movementsList = documentList({
  name: "inventory.movement_list",
  read: InventoryCapabilities.stockRead,
  limitedTo: "warehouse",
  documents: { table: movements, id: movements.id, tenantId: movements.tenantId },
  only: (scope) =>
    sql`${movements.warehouseId} in (select ${warehouses.id} from ${warehouses} where ${reached(scope)})`,
  order: { newest: movements.createdAt, instant: true },
  search: (words) =>
    words.trim() === ""
      ? undefined
      : sql`exists (
          select from ${items}
          where ${items.tenantId} = ${movements.tenantId} and ${items.id} = ${movements.itemId}
            and ${wordsMatch(itemSearchText(items), words)}
        )`,
  fields: {
    item: { kind: "reference", target: "product.product", column: movements.itemId },
    warehouse: {
      kind: "reference",
      target: "inventory.warehouse",
      column: movements.warehouseId,
    },
    moved: { kind: "date", column: movements.createdAt, instant: true },
    kind: {
      kind: "choice",
      options: {
        receipt: sql`${movements.kind} = 'receipt'`,
        issue: sql`${movements.kind} = 'issue'`,
        reservation: sql`${movements.kind} = 'reservation'`,
        release: sql`${movements.kind} = 'release'`,
      },
    },
    condition: {
      kind: "choice",
      options: {
        available: sql`${movements.condition} = 'available'`,
        inspection: sql`${movements.condition} = 'inspection'`,
        blocked: sql`${movements.condition} = 'blocked'`,
      },
    },
  },
  ranked: { warehouse: movements.warehouseId },
  page: async (db, { where, orderBy, limit, position }) => {
    const rows = await db
      .select({
        document: {
          id: movements.id,
          warehouseId: movements.warehouseId,
          warehouseName: warehouses.name,
          itemId: movements.itemId,
          sku: items.sku,
          itemName: items.name,
          kind: movements.kind,
          condition: movements.condition,
          quantity: movements.quantity,
          reason: movements.reason,
          movedAt: movements.createdAt,
        },
        position,
      })
      .from(movements)
      .innerJoin(items, and(eq(items.tenantId, movements.tenantId), eq(items.id, movements.itemId)))
      .innerJoin(
        warehouses,
        and(eq(warehouses.tenantId, movements.tenantId), eq(warehouses.id, movements.warehouseId)),
      )
      .where(where)
      .orderBy(...orderBy)
      .limit(limit)

    return rows.map(({ document, position: at }) => ({
      position: at,
      document: { ...document, movedAt: document.movedAt.toISOString() },
    }))
  },
})

export const StockListsLive = Layer.effect(
  StockLists,
  Effect.all({ stock: stockList, movements: movementsList }),
)
