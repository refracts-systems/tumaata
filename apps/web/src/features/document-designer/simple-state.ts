import { createContext, createMemo, createSignal, onSettled, useContext } from "solid-js"

import {
  checkSimple,
  releasedAt,
  type LocalizedText,
  type SimpleForm,
  type SimpleList,
  templateOfSimple,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { openEngine } from "../../shared/document-engine/client.ts"
import { record, redo, startHistory, undo } from "./history.ts"
import { createImages, createPages, type ImageSource, problemsOf } from "./pages.ts"
import { jobFor } from "./preview.ts"
import type { TemplateFields } from "./service.ts"
import { type Block, movedTo, nextShown, spotId, spotsOf, withItem } from "./simple-blocks.ts"

export interface SimpleInput extends ImageSource {
  readonly fields: TemplateFields
  readonly start: SimpleForm
  readonly mayDesign: boolean
}

/** What the page, its tools, and the choices beside it share while one simple form is open. */
export const createSimpleEditor = (input: SimpleInput) => {
  const { contract, frame } = input.fields
  const engine = openEngine()
  onSettled(() => engine.close)

  const [history, setHistory] = createSignal(startHistory(input.start))
  const [chosen, setChosen] = createSignal<string | null>(null)
  const [asPrinted, setAsPrinted] = createSignal(!input.mayDesign)
  const [dragged, setDragged] = createSignal<Block | null>(null)
  const form = createMemo(() => history().present)
  const build = () => ({ contract, frame, form: form() })
  const template = createMemo(() => templateOfSimple(build()))
  const images = createImages(input, template)

  const pages = createPages(contract, engine, template, images.bytes, (sample, bytes) =>
    asPrinted()
      ? undefined
      : jobFor(contract, templateOfSimple({ ...build(), ghosts: true }), sample, bytes),
  )

  const change = (next: (form: SimpleForm) => SimpleForm, tag?: string) => {
    if (!input.mayDesign) return
    setHistory((now) => record(now, next(now.present), Date.now(), tag))
  }

  const printedLabel = (
    place: "facts" | "columns",
    { field, label }: SimpleForm["facts"][number],
  ) => label ?? releasedAt({ contract, frame }, place, field)?.label ?? { id: field }

  const move = (list: SimpleList, from: number, to: number) =>
    change((now) => ({ ...now, [list]: movedTo<unknown>(now[list], from, to) }))

  return {
    contract,
    frame,
    mayDesign: input.mayDesign,
    images,
    pages,
    form,
    template,
    change,
    move,
    /** Puts a column on the page, where another one stands when that is given, or takes it off. */
    showColumn: (index: number, shown: boolean, to = index) =>
      change((now) => ({
        ...now,
        columns: movedTo(
          withItem(now.columns, index, (column) => ({ ...column, shown })),
          index,
          to,
        ),
      })),
    /** Takes a fact or a column one place on, among those that are seen. */
    step: (block: Block, by: -1 | 1) => {
      if (!("index" in block)) return

      const to = block.kind === "columns" ? nextShown(form(), block.index, by) : block.index + by

      if (to !== undefined) move(block.kind, block.index, to)
    },
    spots: createMemo(() => (asPrinted() ? [] : spotsOf(build(), pages.preview()?.boxes ?? []))),
    chosen,
    choose: (id: string | null) => setChosen(id),
    chooseBlock: (block: Block) => setChosen(spotId(form(), block)),
    asPrinted,
    setAsPrinted: (on: boolean) => {
      setChosen(null)
      setAsPrinted(on)
    },
    dragged,
    drag: (block: Block | null) => setDragged(block),
    problems: createMemo(() =>
      problemsOf(
        checkSimple(build(), new Set(images.list().map(({ name }) => name))),
        pages.found(),
      ),
    ),
    /** The name of a fact or a column: the tenant's own, or its owner's. */
    labelOf: (place: "facts" | "columns", index: number): LocalizedText => {
      const item = form()[place][index]

      return item === undefined ? { id: "" } : printedLabel(place, item)
    },
    canUndo: () => history().past.length > 0,
    canRedo: () => history().future.length > 0,
    undo: () => setHistory(undo),
    redo: () => setHistory(redo),
  }
}

export type SimpleEditor = ReturnType<typeof createSimpleEditor>

export const SimpleContext = createContext<SimpleEditor>()

export const useSimple = () => useContext(SimpleContext)
