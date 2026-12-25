import { paperOf } from "../../../../../framework/foundation/document-template/mod.ts"
import type { NodeBox } from "../../../../../framework/platform/document-engine/mod.ts"
import {
  canStand,
  isInside,
  isPlaced,
  placedAt,
  type NodePart,
  type Part,
  type Parts,
  type Point,
  type Rect,
  sectionOf,
  type Spot,
  type Within,
  withinOf,
} from "./model.ts"

/** What the pointer means on a page the engine drew. All lengths are millimetres on the page. */

/** The part of a page that a node covers. */
export type Boxes = ReadonlyArray<NodeBox>

const contains = (rect: Rect, { x, y }: Point) =>
  x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height

const area = (rect: Rect) => rect.width * rect.height

/** A line is hard to hit, so its box is at least two millimetres in both directions. */
const touchable = (rect: Rect): Rect => {
  const wider = Math.max(0, 2 - rect.width) / 2
  const higher = Math.max(0, 2 - rect.height) / 2

  return {
    x: rect.x - wider,
    y: rect.y - higher,
    width: rect.width + wider * 2,
    height: rect.height + higher * 2,
  }
}

/** The innermost node under a point, the smallest when several overlap. */
export const nodeAt = (
  boxes: Boxes,
  parts: Parts,
  page: number,
  point: Point,
): string | undefined =>
  boxes
    .flatMap((box) => {
      const part = parts.get(box.node)

      return part !== undefined && box.page === page && contains(touchable(box), point)
        ? [{ id: box.node, depth: part.depth, area: area(box) }]
        : []
    })
    .toSorted((left, right) => right.depth - left.depth || left.area - right.area)
    .at(0)?.id

/** The box of a node on a page, or on the first page it stands on. */
export const boxOf = (boxes: Boxes, id: string, page?: number): NodeBox | undefined =>
  boxes.find((box) => box.node === id && (page === undefined || box.page === page))

/** The section each page belongs to. A page without a node of its own follows the one before. */
export const pageSections = (
  boxes: Boxes,
  parts: Parts,
  pages: number,
): ReadonlyArray<string | undefined> => {
  const found = new Map(
    boxes.map((box) => [box.page, sectionOf(parts, box.node)] as const).toReversed(),
  )

  const first = [...parts.values()].find((part) => part.kind === "section")?.id
  let current = first

  return Array.from({ length: pages }, (_, index) => {
    current = found.get(index + 1) ?? current

    return current
  })
}

/** The area inside the margins, or undefined for a roll, which has no fixed height. */
export const contentArea = (part: Part | undefined, height: number): Rect | undefined => {
  if (part?.kind !== "section") return undefined
  const { margin } = part.value.paper

  return {
    x: margin.left,
    y: margin.top,
    width: paperOf(part.value.paper).width - margin.left - margin.right,
    height: height - margin.top - margin.bottom,
  }
}

/** A line that shows what a moved edge lines up with. */
export interface Guide {
  readonly axis: "x" | "y"
  readonly at: number
}

export interface Snap {
  readonly x: number
  readonly y: number
  readonly guides: ReadonlyArray<Guide>
}

const edges = (rect: Rect, axis: "x" | "y") => {
  const size = axis === "x" ? rect.width : rect.height

  return [rect[axis], rect[axis] + size / 2, rect[axis] + size]
}

const nearest = (moving: Rect, still: ReadonlyArray<Rect>, axis: "x" | "y", reach: number) =>
  edges(moving, axis)
    .flatMap((edge) =>
      still.flatMap((rect) => edges(rect, axis).map((at) => ({ at, by: at - edge }))),
    )
    .filter(({ by }) => Math.abs(by) <= reach)
    .toSorted((left, right) => Math.abs(left.by) - Math.abs(right.by))
    .at(0)

const toGrid = (value: number, grid: number) => Math.round(value / grid) * grid - value

/** How far to move a rectangle so it lines up with another, or else with the grid. */
export const snap = (
  moving: Rect,
  still: ReadonlyArray<Rect>,
  { reach, grid }: { readonly reach: number; readonly grid: number },
): Snap => {
  const x = nearest(moving, still, "x", reach)
  const y = nearest(moving, still, "y", reach)

  return {
    x: x?.by ?? toGrid(moving.x, grid),
    y: y?.by ?? toGrid(moving.y, grid),
    guides: [
      ...(x === undefined ? [] : [{ axis: "x" as const, at: x.at }]),
      ...(y === undefined ? [] : [{ axis: "y" as const, at: y.at }]),
    ],
  }
}

/** Where a dropped node goes, and the line or area that shows it. */
export interface Drop {
  readonly spot: Spot
  readonly mark: Rect
}

interface Dropping {
  readonly boxes: Boxes
  readonly parts: Parts
  readonly page: number
  readonly point: Point
  readonly section: string | undefined
  readonly area: Rect | undefined
  /** The node that is moved; it cannot go into itself. */
  readonly moved?: NodePart
}

const accepts = (within: Within | undefined, moved: NodePart | undefined) =>
  within !== undefined && (moved === undefined || canStand(moved.value, within))

/** The innermost group under the point that can hold the node, or the section of the page. */
const containerAt = ({ boxes, parts, page, point, section, moved }: Dropping) =>
  boxes
    .flatMap((box) => {
      const part = parts.get(box.node)

      const fits =
        box.page === page &&
        part?.kind === "node" &&
        part.value.kind === "group" &&
        contains(box, point) &&
        accepts(part.value.layout, moved) &&
        (moved === undefined || !isInside(parts, part.id, moved.id))

      return fits ? [part] : []
    })
    .toSorted((left, right) => right.depth - left.depth)
    .at(0)?.id ?? section

const sidewaysLayouts = new Set<Within>(["row"])

const lineBefore = (box: Rect, sideways: boolean): Rect =>
  sideways ? { ...box, x: box.x - 0.5, width: 0 } : { ...box, y: box.y - 0.5, height: 0 }

const lineAfter = (box: Rect, sideways: boolean): Rect =>
  sideways
    ? { ...box, x: box.x + box.width + 0.5, width: 0 }
    : { ...box, y: box.y + box.height + 0.5, height: 0 }

const isPast = (box: Rect, point: Point, sideways: boolean) =>
  sideways ? point.x > box.x + box.width / 2 : point.y > box.y + box.height / 2

const between = (dropping: Dropping, container: string, within: Within): Drop | undefined => {
  const { boxes, parts, page, point } = dropping
  const sideways = sidewaysLayouts.has(within)

  const children = [...parts.values()]
    .flatMap((part) => {
      const box = part.parent === container ? boxOf(boxes, part.id, page) : undefined

      return part.kind === "node" && box !== undefined ? [{ index: part.index, box }] : []
    })
    .toSorted((left, right) => left.index - right.index)

  const next = children.find(({ box }) => !isPast(box, point, sideways))

  if (next !== undefined) {
    return { spot: { container, index: next.index }, mark: lineBefore(next.box, sideways) }
  }

  const last = children.at(-1)

  if (last !== undefined) {
    return { spot: { container, index: last.index + 1 }, mark: lineAfter(last.box, sideways) }
  }

  const area = boxOf(boxes, container, page) ?? dropping.area

  return area === undefined ? undefined : { spot: { container, index: 0 }, mark: area }
}

/** Where a node lands when it is let go over a page that flows. */
export const dropAt = (dropping: Dropping): Drop | undefined => {
  const { boxes, parts, page, point } = dropping
  const container = containerAt(dropping)

  if (container === undefined) return undefined
  const within = withinOf(parts, container)

  if (within === undefined) return undefined

  if (!isPlaced(within)) return between(dropping, container, within)
  const area = boxOf(boxes, container, page)

  if (area === undefined) return undefined
  const part = parts.get(container)

  const index =
    part?.kind === "node" && part.value.kind === "group" ? part.value.children.length : 0

  const at = { x: Math.round(point.x - area.x), y: Math.round(point.y - area.y) }

  return { spot: { container, index, point: at }, mark: area }
}

/** `corner` is the one at the bottom and the right, where a drag starts most often. */
export const handles = [
  "right",
  "bottom",
  "corner",
  "left",
  "top",
  "top_left",
  "top_right",
  "bottom_left",
] as const

export type Handle = (typeof handles)[number]

/** Handles that move the start of a node, which only a node with a fixed place has. */
const fromLeft = new Set<Handle>(["left", "top_left", "bottom_left"])
const fromTop = new Set<Handle>(["top", "top_left", "top_right"])

/** What a handle does along each side. */
export const sidesOf = (handle: Handle) => ({
  left: fromLeft.has(handle),
  top: fromTop.has(handle),
  wide: handle !== "top" && handle !== "bottom",
  high: handle !== "left" && handle !== "right",
})

/** A size that a handle changes; undefined leaves that direction to the content. */
interface Size {
  readonly width: number
  readonly height: number
}

const sized = (value: number) => Math.round(Math.max(1, Math.min(420, value)) * 10) / 10

type Resize = (part: NodePart, size: Size, handle: Handle) => NodePart["value"] | undefined

const resizePlaced: Resize = ({ value }, size, handle) => {
  if (value.at === undefined) return undefined
  const { wide, high } = sidesOf(handle)

  return placedAt(value, {
    ...value.at,
    ...(wide ? { width: sized(size.width) } : undefined),
    ...(high ? { height: sized(size.height) } : undefined),
  })
}

const resizePicture: Resize = ({ value }, size, handle) => {
  if (value.kind !== "image" && value.kind !== "barcode") return undefined
  const { wide, high } = sidesOf(handle)
  const width = Math.max(value.kind === "barcode" ? 5 : 1, sized(size.width))
  const height = Math.max(value.kind === "barcode" ? 5 : 1, sized(size.height))

  return {
    ...value,
    ...(wide ? { wide: width } : undefined),
    ...(high ? { high: height } : undefined),
    ...(wide && value.at !== undefined ? { at: { ...value.at, width } } : undefined),
  }
}

const resizeHeight: Resize = ({ value }, size, handle) => {
  if (handle !== "bottom") return undefined

  if (value.kind === "space") return { ...value, high: sized(size.height) }

  return value.kind === "group" && value.layout === "positioned" && value.at?.height === undefined
    ? { ...value, high: sized(size.height) }
    : undefined
}

const resizeCell: Resize = ({ value, within }, size, handle) =>
  within === "row" && handle === "right"
    ? { ...value, width: { unit: "mm", value: sized(size.width) } }
    : undefined

/** The node with a new size, or undefined when that handle cannot change this node. */
export const resized: Resize = (part, size, handle) =>
  resizePicture(part, size, handle) ??
  resizeHeight(part, size, handle) ??
  resizePlaced(part, size, handle) ??
  resizeCell(part, size, handle)

const startsAt = (part: NodePart, handle: Handle) => {
  const { left, top } = sidesOf(handle)

  return part.value.at !== undefined || (!left && !top)
}

/** The handles that change this node. A turned node is sized by its numbers. */
export const handlesOf = (part: NodePart): ReadonlyArray<Handle> =>
  (part.value.at?.rotate ?? 0) === 0
    ? handles.filter(
        (handle) =>
          startsAt(part, handle) && resized(part, { width: 10, height: 10 }, handle) !== undefined,
      )
    : []
