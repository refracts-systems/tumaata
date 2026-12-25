import {
  printedColumns,
  type SimpleBuild,
  type SimpleForm,
  simpleItemAt,
  simpleItemId,
  type SimpleList,
  simplePartOf,
} from "../../../../../framework/foundation/document-template/mod.ts"
import type { Boxes } from "./geometry.ts"
import type { Rect } from "./model.ts"

/** What can be chosen on the page of a simple form, and how each choice changes its settings. */

export type Block =
  | { readonly kind: "logo" | "head" | "title" | "words" | "note" | "terms" | "data" }
  | { readonly kind: SimpleList; readonly index: number }

export interface Spot {
  /** Follows a fact or a column when its place in the order changes. */
  readonly id: string
  readonly block: Block
  readonly page: number
  readonly rect: Rect
}

const single = new Map<string, Block>([
  ["logo", { kind: "logo" }],
  ["head", { kind: "head" }],
  ["title", { kind: "title" }],
  ["words", { kind: "words" }],
  ["note", { kind: "note" }],
  ["terms", { kind: "terms" }],
  // These print facts of the document, so there is nothing to type.
  ["sender", { kind: "data" }],
  ["number", { kind: "data" }],
  ["receiver", { kind: "data" }],
])

const blockOf = (form: SimpleForm, part: string): Block | undefined => {
  const item = simpleItemAt(form, part)

  return item === undefined ? single.get(part) : { kind: item.list, index: item.index }
}

/** The id of a block, which edits and problems use too. It stays the same while the block moves. */
export const spotId = (form: SimpleForm, block: Block) =>
  "index" in block ? simpleItemId(form, block.kind, block.index) : block.kind

const around = (one: Rect, other: Rect): Rect => {
  const x = Math.min(one.x, other.x)
  const y = Math.min(one.y, other.y)

  return {
    x,
    y,
    width: Math.max(one.x + one.width, other.x + other.width) - x,
    height: Math.max(one.y + one.height, other.y + other.height) - y,
  }
}

/** The heading of the terms and their text are one block, which starts on its first page. */
const joined = (seen: Spot | undefined, spot: Spot): Spot => {
  if (seen === undefined) return spot

  return seen.page === spot.page ? { ...seen, rect: around(seen.rect, spot.rect) } : seen
}

const inReadingOrder = (one: Spot, other: Spot) =>
  one.page - other.page || one.rect.y - other.rect.y || one.rect.x - other.rect.x

const headingHeight = { tight: 5.9, normal: 7.1, open: 8.7 } as const

/** The headings of the columns. The engine says where the table is, and the settings how wide each is. */
const columnSpots = (build: SimpleBuild, boxes: Boxes): ReadonlyArray<Spot> => {
  const table = boxes.find((box) => box.node === "lines")

  if (table === undefined) return []
  const columns = printedColumns(build)
  const fixed = columns.reduce((sum, { width }) => sum + (width ?? 0), 0)
  let x = table.x

  return columns.map(({ field, index, width }) => {
    const taken = width ?? Math.max(1, table.width - fixed)
    const start = x
    x += taken

    return {
      id: `columns.${field}`,
      block: { kind: "columns", index },
      page: table.page,
      rect: {
        x: start,
        y: table.y,
        width: taken,
        height: headingHeight[build.form.look.density],
      },
    }
  })
}

/** Everything that can be chosen, in the order it is read. */
export const spotsOf = (build: SimpleBuild, boxes: Boxes): ReadonlyArray<Spot> => {
  const found = new Map<string, Spot>()

  const nodes = boxes.flatMap((box) => {
    const id = simplePartOf(build.form, box.node)
    const block = blockOf(build.form, id)

    // The table has one box, and its headings are found from the settings.
    return block === undefined || block.kind === "columns"
      ? []
      : [{ id, block, page: box.page, rect: box }]
  })

  for (const spot of nodes) found.set(spot.id, joined(found.get(spot.id), spot))

  return [...found.values(), ...columnSpots(build, boxes)].toSorted(inReadingOrder)
}

export const withItem = <Item>(
  items: ReadonlyArray<Item>,
  index: number,
  change: (item: Item) => Item,
) => items.map((item, order) => (order === index ? change(item) : item))

/** Takes an item to the place of another, which makes room for it. */
export const movedTo = <Item>(items: ReadonlyArray<Item>, from: number, to: number) => {
  const item = items[from]

  if (item === undefined || to < 0 || to >= items.length) return items

  return items.toSpliced(from, 1).toSpliced(to, 0, item)
}

/** The next place that is seen: hidden columns stand in between without taking room. */
export const nextShown = (
  { columns }: SimpleForm,
  index: number,
  by: -1 | 1,
): number | undefined => {
  for (let at = index + by; at >= 0 && at < columns.length; at += by) {
    if (columns[at]!.shown) return at
  }

  return undefined
}
