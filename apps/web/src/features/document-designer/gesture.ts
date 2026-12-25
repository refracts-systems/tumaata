import {
  type Boxes,
  boxOf,
  type Drop,
  dropAt,
  type Guide,
  type Handle,
  sidesOf,
  snap,
} from "./geometry.ts"
import { isInside, isPlaced, type NodePart, type Parts, type Point, type Rect } from "./model.ts"

/** What a press, a drag, and letting go mean on the pages, apart from the browser's events. */

/** How far a pointer moves, in millimetres, before a press becomes a drag. */
const dragStart = 1

export interface Moving {
  readonly kind: "move"
  readonly page: number
  readonly start: Point
  /** The node under the pointer, chosen when the press turns out to be a click. */
  readonly under: string
  readonly parts: ReadonlyArray<NodePart>
}

export interface Sizing {
  readonly kind: "size"
  readonly page: number
  readonly start: Point
  readonly part: NodePart
  readonly handle: Handle
  readonly rect: Rect
}

/** Drawing an area on an empty part of a page, to choose what lies in it. */
export interface Banding {
  readonly kind: "band"
  readonly page: number
  readonly start: Point
}

export type Gesture = Moving | Sizing | Banding

/** What a gesture would do if the pointer were let go now. */
export interface Intent {
  readonly page: number
  readonly by: Point
  readonly guides: ReadonlyArray<Guide>
  readonly drop: Drop | undefined
  readonly rect: Rect | undefined
}

/** The pages as the engine drew them, and the parts on them. */
export interface Scene {
  readonly boxes: Boxes
  readonly parts: Parts
  readonly sections: ReadonlyArray<string | undefined>
  readonly areaOf: (page: number) => Rect | undefined
  /** The master page a person works on there, which takes what is dropped anywhere on the page. */
  readonly masterAt?: (page: number) => MasterSpot | undefined
}

export interface MasterSpot {
  readonly id: string
  readonly count: number
  readonly sheet: Rect
}

/** Where the pointer is now. */
export interface Pull {
  /** On the page where the gesture began, also when it has left that page. */
  readonly point: Point
  /** On the page under the pointer. */
  readonly over: { readonly page: number; readonly point: Point }
  /** Without lining up with anything. */
  readonly free: boolean
}

export const nothing = (page: number): Intent => ({
  page,
  by: { x: 0, y: 0 },
  guides: [],
  drop: undefined,
  rect: undefined,
})

export const shifted = (rect: Rect, by: Point): Rect => ({
  ...rect,
  x: rect.x + by.x,
  y: rect.y + by.y,
})

/** The chosen nodes when the one under the pointer is among them, or else that one. */
export const heldParts = (
  parts: Parts,
  selection: ReadonlyArray<string>,
  under: string,
): ReadonlyArray<NodePart> => {
  const held = selection.some((id) => isInside(parts, under, id))

  return (held ? selection : [under]).flatMap((id) => {
    const part = parts.get(id)

    return part?.kind === "node" ? [part] : []
  })
}

export const dropping = (
  { boxes, parts, sections, areaOf, masterAt }: Scene,
  page: number,
  point: Point,
  moved?: NodePart,
): Drop | undefined => {
  if (masterAt === undefined) {
    return dropAt({
      boxes,
      parts,
      page,
      point,
      section: sections[page - 1],
      area: areaOf(page),
      ...(moved === undefined ? undefined : { moved }),
    })
  }

  const master = masterAt(page)
  const at = { x: Math.round(point.x), y: Math.round(point.y) }

  return master === undefined
    ? undefined
    : { spot: { container: master.id, index: master.count, point: at }, mark: master.sheet }
}

/** Several nodes that flow have no one place to go. */
const flowing = (scene: Scene, now: Moving, { over }: Pull): Intent => {
  const [part, another] = now.parts

  if (part === undefined || another !== undefined) return nothing(now.page)

  return { ...nothing(over.page), drop: dropping(scene, over.page, over.point, part) }
}

const sliding = (scene: Scene, now: Moving, by: Point, free: boolean): Intent => {
  const { boxes, parts, areaOf } = scene
  const [lead] = now.parts
  const first = lead === undefined ? undefined : boxOf(boxes, lead.id, now.page)

  if (first === undefined || free) return { ...nothing(now.page), by }
  const moved = new Set(now.parts.map((part) => part.id))

  const still = boxes.filter(
    (box) =>
      box.page === now.page && !moved.has(box.node) && parts.get(box.node)?.parent === lead?.parent,
  )

  const area = areaOf(now.page)

  const snapped = snap(shifted(first, by), area === undefined ? still : [...still, area], {
    reach: 1.5,
    grid: 1,
  })

  return {
    ...nothing(now.page),
    by: { x: by.x + snapped.x, y: by.y + snapped.y },
    guides: snapped.guides,
  }
}

/** Nodes with a fixed place slide; one that flows looks for another place in the flow. */
export const moving = (scene: Scene, now: Moving, pull: Pull): Intent => {
  const by = { x: pull.point.x - now.start.x, y: pull.point.y - now.start.y }

  if (Math.hypot(by.x, by.y) < dragStart) return nothing(now.page)

  return now.parts.every((part) => isPlaced(part.within))
    ? sliding(scene, now, by, pull.free)
    : flowing(scene, now, pull)
}

/** The far side stays where it is while the near side follows the pointer. */
const stretched = (start: number, size: number, by: number, grid: number, near: boolean) => {
  const next = Math.max(1, Math.round((size + (near ? -by : by)) / grid) * grid)

  return { start: near ? start + size - next : start, size: next }
}

export const sizing = (now: Sizing, { point, free }: Pull): Intent => {
  const grid = free ? 0.1 : 1
  const { rect, start, handle } = now
  const { left, top, wide, high } = sidesOf(handle)
  const across = stretched(rect.x, rect.width, wide ? point.x - start.x : 0, grid, left)
  const down = stretched(rect.y, rect.height, high ? point.y - start.y : 0, grid, top)

  return {
    ...nothing(now.page),
    rect: {
      ...rect,
      ...(wide ? { x: across.start, width: across.size } : undefined),
      ...(high ? { y: down.start, height: down.size } : undefined),
    },
  }
}

/** The area between the press and the pointer, or nothing while it is still a click. */
export const banding = (now: Banding, { point }: Pull): Intent => {
  const by = { x: point.x - now.start.x, y: point.y - now.start.y }

  if (Math.hypot(by.x, by.y) < dragStart) return nothing(now.page)

  return {
    ...nothing(now.page),
    rect: {
      x: Math.min(point.x, now.start.x),
      y: Math.min(point.y, now.start.y),
      width: Math.abs(by.x),
      height: Math.abs(by.y),
    },
  }
}
