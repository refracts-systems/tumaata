import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  onSettled,
  useContext,
} from "solid-js"

import {
  checkTemplate,
  childrenOf,
  type FormTemplate,
  type GroupNode,
  imagesOf,
  type LocalizedText,
  type TemplateNode,
  type TemplateProblem,
} from "../../../../../framework/foundation/document-template/mod.ts"
import type {
  RenderPreview,
  RenderProblem,
} from "../../../../../framework/platform/document-engine/mod.ts"
import { type EngineClient, openEngine } from "../../shared/document-engine/client.ts"
import type { Boxes } from "./geometry.ts"
import { record, redo, startHistory, undo } from "./history.ts"
import { makeMaster, makeObject, makeSection, nodeForField, type ObjectKind } from "./library.ts"
import {
  arrangeGroup,
  copiesOf,
  type FieldChoice,
  choicesOf,
  groupNodes,
  insertNodes,
  listsIn,
  newId,
  outermost,
  partsOf,
  type Rect,
  removeParts,
  scopeOf,
  sectionOf,
  type Spot,
  spotAfter,
  ungroup,
  canStand,
  withinOf,
} from "./model.ts"
import { createPreviewLoop, jobFor } from "./preview.ts"
import type { StoredTemplate, TemplateFields, TemplateImage } from "./service.ts"

/** A reason a document would not print whole, and the part to look at. */
export interface Problem {
  readonly kind: TemplateProblem["kind"] | RenderProblem["kind"]
  readonly node: string | null
  readonly detail: string
  /** The sample that shows it, when only a document does. */
  readonly sample?: string
}

export interface DesignerInput {
  readonly fields: TemplateFields
  readonly stored: StoredTemplate
  readonly images: ReadonlyArray<TemplateImage>
  readonly mayDesign: boolean
  readonly loadImage: (name: string) => Promise<Uint8Array>
}

/** An object of the library, or a field of the document. */
export type LibraryItem =
  | { readonly kind: "object"; readonly object: ObjectKind }
  | { readonly kind: "field"; readonly path: string }

type Change = (template: FormTemplate) => FormTemplate

/** The images the engine can draw: the bytes of every image the template places. */
const createImages = (input: DesignerInput, template: () => FormTemplate) => {
  const [list, setList] = createSignal(input.images)
  const [bytes, setBytes] = createSignal<ReadonlyMap<string, Uint8Array>>(new Map())
  const asked = new Set<string>()

  const keep = (name: string, content: Uint8Array) => {
    setBytes((known) => new Map([...known, [name, content]]))
  }

  createEffect(
    () => imagesOf(template()),
    (names) => {
      for (const name of names) {
        if (asked.has(name)) continue
        asked.add(name)
        // An image that cannot be read stays empty, and the check of the template names it.
        void input.loadImage(name).then(
          (content) => keep(name, content),
          () => asked.delete(name),
        )
      }
    },
  )

  return {
    list,
    bytes,
    add: (image: TemplateImage, content: Uint8Array) => {
      asked.add(image.name)
      keep(image.name, content)
      setList((known) => [...known.filter((one) => one.name !== image.name), image])
    },
  }
}

type Status = "loading" | "ready" | "failed"

/** The pages of the chosen sample and the problems of every sample. */
const createPages = (
  input: DesignerInput,
  engine: EngineClient,
  template: () => FormTemplate,
  images: () => ReadonlyMap<string, Uint8Array>,
) => {
  const { contract } = input.fields
  const names = contract.samples.map((sample) => sample.name)
  const [sample, setSample] = createSignal(names[0] ?? "")
  const [preview, setPreview] = createSignal<RenderPreview | null>(null)
  const [status, setStatus] = createSignal<Status>("loading")
  const [checked, setChecked] = createSignal(false)
  const [attempt, setAttempt] = createSignal(0)

  const [found, setFound] = createSignal<ReadonlyMap<string, ReadonlyArray<RenderProblem>>>(
    new Map(),
  )

  const loop = createPreviewLoop(engine, {
    onPreview: (_, next) => {
      setPreview(next)
      setStatus("ready")
    },
    onProblems: (name, problems) => {
      setStatus("ready")
      setFound((known) => new Map([...known, [name, problems]]))
    },
    onChecked: () => setChecked(true),
    onFailed: () => setStatus("failed"),
  })

  createEffect(
    () => ({ shown: sample(), now: template(), bytes: images(), again: attempt() }),
    ({ shown, now, bytes }) => {
      setChecked(false)
      loop.request(shown, names, (name) => jobFor(contract, now, name, bytes))
    },
  )

  onSettled(() => loop.stop)

  return {
    sample,
    setSample,
    preview,
    status,
    checked,
    found,
    retry: () => {
      setStatus("loading")
      setAttempt((count) => count + 1)
    },
    job: () => jobFor(contract, template(), sample(), images()),
  }
}

/** Everything the panels and the canvas share while one template is open. */
export const createDesigner = (input: DesignerInput) => {
  const { contract } = input.fields
  const engine = openEngine()
  onSettled(() => engine.close)

  const [history, setHistory] = createSignal(startHistory(input.stored.draft))
  const [chosen, setChosen] = createSignal<ReadonlyArray<string>>([])
  const [dragged, setDragged] = createSignal<LibraryItem | null>(null)
  const template = createMemo(() => history().present)
  const parts = createMemo(() => partsOf(template()))
  const images = createImages(input, template)
  const pages = createPages(input, engine, template, images.bytes)

  /** The chosen parts that are still there. */
  const selection = createMemo(() => chosen().filter((id) => parts().has(id)))
  const boxes = (): Boxes => pages.preview()?.boxes ?? []

  /** Where each node landed on the first page that shows it. */
  const rects = createMemo(
    (): ReadonlyMap<string, Rect> =>
      new Map(
        boxes()
          .toReversed()
          .map((box) => [box.node, box]),
      ),
  )

  const change = (next: Change, tag?: string) => {
    if (!input.mayDesign) return
    setHistory((now) => record(now, next(now.present), Date.now(), tag))
  }

  const insert = (nodes: ReadonlyArray<TemplateNode>, spot: Spot) => {
    const within = withinOf(parts(), spot.container)

    if (within === undefined) return

    const standing = nodes.map((node) =>
      node.kind === "ellipse" && !canStand(node, within) ? framed(template(), node) : node,
    )

    change((now) => insertNodes(now, spot, standing))
    setChosen(standing.map((node) => node.id))
  }

  const listsOf = (id: string | null) => parts().get(id ?? "")?.lists ?? []

  const nextSpot = () => spotAfter(template(), parts(), selection().at(-1))

  const making = (spot: Spot) => ({
    contract,
    template: template(),
    lists: listsIn(parts(), spot.container),
  })

  const problems = createMemo((): ReadonlyArray<Problem> => {
    const names = new Set(images.list().map((image) => image.name))

    return [
      ...checkTemplate(contract, template(), names),
      ...[...pages.found()].flatMap(([sample, list]) => list.map((one) => ({ ...one, sample }))),
    ]
  })

  return {
    contract,
    mayDesign: input.mayDesign,
    engine,
    template,
    parts,
    boxes,
    rects,
    images,
    pages,
    problems,
    selection,
    selected: () => (selection().length === 1 ? parts().get(selection()[0]!) : undefined),
    select: (ids: ReadonlyArray<string>) => setChosen(ids),
    /** Chooses the part a problem names: a column or a style stands inside another part. */
    reveal: (id: string | null) => {
      const holder = [...parts().values()].find(
        (part) =>
          part.id === id ||
          (part.kind === "node" &&
            part.value.kind === "table" &&
            part.value.columns.some((column) => column.id === id)),
      )

      setChosen(holder === undefined ? [] : [holder.id])
    },
    /** Adds a part to the choice, or takes it out. */
    toggle: (id: string) =>
      setChosen((now) => (now.includes(id) ? now.filter((one) => one !== id) : [...now, id])),
    change,
    canUndo: () => history().past.length > 0,
    canRedo: () => history().future.length > 0,
    undo: () => setHistory(undo),
    redo: () => setHistory(redo),
    /** What a person drags from a panel onto a page. */
    dragged,
    drag: (item: LibraryItem | null) => setDragged(item),
    add: (item: LibraryItem, spot: Spot = nextSpot()) => {
      const node =
        item.kind === "object"
          ? makeObject(item.object, making(spot))
          : nodeForField(making(spot), item.path)

      if (node !== undefined) insert([node], spot)
    },
    addSection: (name: string) => {
      const section = makeSection(template(), name)
      change((now) => ({ ...now, sections: [...now.sections, section] }))
      setChosen([section.id])
    },
    /** A master page for the section of the chosen part, or for the last one. */
    addMaster: (name: string) => {
      const owner = sectionOf(parts(), selection()[0] ?? "") ?? template().sections.at(-1)!.id
      const master = makeMaster(template(), name)

      change((now) => ({
        ...now,
        sections: now.sections.map((section) =>
          section.id === owner ? { ...section, masters: [...section.masters, master] } : section,
        ),
      }))
      setChosen([master.id])
    },
    group: () => {
      const made = groupNodes(template(), selection(), rects())

      if (made === undefined) return
      change(() => made.template)
      setChosen([made.group])
    },
    ungroup: (id: string) => {
      const part = parts().get(id)
      const freed = part?.kind === "node" ? childrenOf(part.value).map((child) => child.id) : []
      change((now) => ungroup(now, id))
      setChosen(freed)
    },
    arrange: (id: string, layout: GroupNode["layout"]) =>
      change((now) => arrangeGroup(now, id, layout, rects())),
    remove: (ids: ReadonlyArray<string>) => {
      const first = parts().get(ids[0] ?? "")
      change((now) => removeParts(now, new Set(ids)))
      setChosen(first === undefined || first.parent === null ? [] : [first.parent])
    },
    duplicate: (ids: ReadonlyArray<string>) => {
      const outer = outermost(parts(), ids)
      const last = outer.at(-1)

      if (last === undefined) return

      const copies = copiesOf(
        template(),
        outer.map((part) => part.value),
      )

      insert(copies, { container: last.parent!, index: last.index + 1 })
    },
    /** The label its owner gave a field, or the name of one that is no longer released. */
    fieldLabel: (id: string | null, path: string): LocalizedText => {
      const found = choicesOf(scopeOf(contract, listsOf(id))).find((one) => one.path === path)

      return found?.label ?? { id: path }
    },
    /** The values and lists a part can name; `list` adds the fields of a table's rows. */
    choices: (id: string | null, list?: string): ReadonlyArray<FieldChoice> => {
      const lists = listsOf(id)

      return choicesOf(scopeOf(contract, list === undefined ? lists : [...lists, list]))
    },
  }
}

const framed = (template: FormTemplate, node: TemplateNode): TemplateNode => ({
  id: newId(template, "group"),
  kind: "group",
  layout: "positioned",
  high: 20,
  children: [{ ...node, at: { x: 0, y: 0, width: 40, height: 20 } }],
})

export type Designer = ReturnType<typeof createDesigner>

export const DesignerContext = createContext<Designer>()

export const useDesigner = () => useContext(DesignerContext)
