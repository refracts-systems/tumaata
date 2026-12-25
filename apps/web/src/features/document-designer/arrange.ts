import type { FormTemplate } from "../../../../../framework/foundation/document-template/mod.ts"
import { type Boxes, type Handle, resized } from "./geometry.ts"
import {
  type NodePart,
  outermost,
  type Parts,
  partsOf,
  type Rect,
  replaceNode,
  siblings,
  editChildren,
} from "./model.ts"

/** What one command does to several placed nodes: the same size, and what lies over what. */

export const sizes = ["width", "height"] as const

export type Alike = (typeof sizes)[number]

const pulled: Record<Alike, Handle> = { width: "right", height: "bottom" }

/** Gives every node the size of the first one chosen. */
export const sizeAlike = (
  template: FormTemplate,
  ids: ReadonlyArray<string>,
  size: Alike,
  rects: ReadonlyMap<string, Rect>,
): FormTemplate => {
  const [first, ...others] = ids
  const model = rects.get(first ?? "")
  const parts = partsOf(template)

  if (model === undefined) return template

  return others.reduce((next, id) => {
    const part = parts.get(id)
    const node = part?.kind === "node" ? resized(part, model, pulled[size]) : undefined

    return node === undefined ? next : replaceNode(next, node)
  }, template)
}

export const layers = ["front", "forward", "backward", "back"] as const

export type Layer = (typeof layers)[number]

/** Where the chosen ones start among the others. A later sibling prints over an earlier one. */
const layerStart: Record<Layer, (first: number, others: number) => number> = {
  front: (_, others) => others,
  forward: (first, others) => Math.min(others, first + 1),
  backward: (first) => Math.max(0, first - 1),
  back: () => 0,
}

/** Moves siblings over or under what stands at the same place. */
export const restack = (
  template: FormTemplate,
  ids: ReadonlyArray<string>,
  layer: Layer,
): FormTemplate => {
  const chosen = siblings(partsOf(template), ids)
  const first = chosen[0]

  if (first?.parent === undefined || first.parent === null) return template
  const moved = new Set(ids)

  return editChildren(template, first.parent, (nodes) => {
    const others = nodes.filter((node) => !moved.has(node.id))
    const start = layerStart[layer](first.index, others.length)

    return [
      ...others.slice(0, start),
      ...nodes.filter((node) => moved.has(node.id)),
      ...others.slice(start),
    ]
  })
}

const encloses = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height

/** The nodes that lie wholly inside an area drawn on a page. A group stands for its children. */
export const enclosed = (
  boxes: Boxes,
  parts: Parts,
  page: number,
  area: Rect,
): ReadonlyArray<string> => {
  const inside = boxes.flatMap((box) =>
    box.page === page && encloses(area, box) ? [box.node] : [],
  )

  return outermost(parts, [...new Set(inside)]).map((part: NodePart) => part.id)
}
