import { createSignal } from "solid-js"
import type { Point } from "./model.ts"

/** How a person looks at the form. None of it changes the form or is saved with it. */

export const desks = ["design", "masters", "pdf", "source"] as const

export type Desk = (typeof desks)[number]

/** A narrow screen shows one of these at a time. */
export const panes = ["pages", "library", "properties"] as const

export type Pane = (typeof panes)[number]

export const zooms = ["fit", "0.5", "0.75", "1", "1.25", "1.5", "2", "3"] as const

export type Zoom = (typeof zooms)[number]

export const grids = ["2", "5", "10"] as const

export type Grid = (typeof grids)[number]

const steps = zooms.slice(1)

export interface PagePoint extends Point {
  readonly page: number
}

export const createView = () => {
  const [desk, setDesk] = createSignal<Desk>("design")
  const [pane, setPane] = createSignal<Pane>("pages")
  const [zoom, setZoom] = createSignal<Zoom>("fit")
  const [rulers, setRulers] = createSignal(true)
  const [grid, setGrid] = createSignal(true)
  const [gridSize, setGridSize] = createSignal<Grid>("5")
  const [edges, setEdges] = createSignal(true)
  const [snaps, setSnaps] = createSignal(true)
  const [names, setNames] = createSignal(false)
  const [cursor, setCursor] = createSignal<PagePoint | null>(null)
  // What a scale of "fit" comes to on this screen, so a step starts from what is seen.
  const [scale, setScale] = createSignal(1)

  return {
    desk,
    setDesk,
    pane,
    setPane,
    zoom,
    setZoom,
    rulers,
    setRulers,
    grid,
    setGrid,
    gridSize,
    setGridSize,
    edges,
    setEdges,
    snaps,
    setSnaps,
    names,
    setNames,
    cursor,
    setCursor,
    scale,
    setScale,
    zoomIn: () => setZoom(steps.find((step) => Number(step) > scale() + 0.01) ?? "3"),
    zoomOut: () => setZoom(steps.findLast((step) => Number(step) < scale() - 0.01) ?? "0.5"),
  }
}

export type View = ReturnType<typeof createView>
