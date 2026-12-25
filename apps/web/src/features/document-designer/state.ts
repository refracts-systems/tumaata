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
  type TextStyleChange,
} from "../../../../../framework/foundation/document-template/mod.ts"
import type {
  RenderPreview,
  RenderProblem,
} from "../../../../../framework/platform/document-engine/mod.ts"
import { type EngineClient, openEngine } from "../../shared/document-engine/client.ts"
import { type Alike, type Layer, restack, sizeAlike } from "./arrange.ts"
import { besideOriginal, type Clip, clipOf, withStylesOf } from "./clip.ts"
import type { Boxes } from "./geometry.ts"
import { goTo, record, redo, startHistory, undo } from "./history.ts"
import { follow, hasLetters, restyle, underline } from "./letters.ts"
import { makeMaster, makeObject, makeSection, nodeForField, type ObjectKind } from "./library.ts"
import { masterOf, partsOnMasters } from "./masters.ts"
import {
  arrangeGroup,
  copiesOf,
  type FieldChoice,
  choicesOf,
  groupNodes,
  insertNodes,
  listsIn,
  newId,
  type NodePart,
  outermost,
  partsOf,
  put,
  type Rect,
  removeParts,
  replaceNode,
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
import { createView, type Desk } from "./view.ts"

/** A reason a document would not print whole, and the part to look at. */
export interface Problem {
  readonly kind: TemplateProblem["kind"] | RenderProblem["kind"]
  readonly node: string | null
  readonly detail: string
  /** The sample that shows it, when only a document does. */
  readonly sample?: string
}

/** What was copied. It outlives one form, so a part can go from one form to another. */
export interface Clipboard {
  readonly clip: () => Clip | null
  readonly keep: (clip: Clip) => void
}

export interface DesignerInput {
  readonly clipboard: Clipboard
  readonly fields: TemplateFields
  readonly stored: StoredTemplate
  readonly images: ReadonlyArray<TemplateImage>
  readonly mayDesign: boolean
  readonly loadImage: (name: string) => Promise<Uint8Array>
}

/** An object of the library, a field of the document, or a block of some form. */
export type LibraryItem =
  | { readonly kind: "block"; readonly clip: Clip }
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
  names: () => boolean,
) => {
  const { contract } = input.fields
  const samples = contract.samples.map((sample) => sample.name)
  const [sample, setSample] = createSignal(samples[0] ?? "")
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
    () => ({
      shown: sample(),
      now: template(),
      bytes: images(),
      named: names(),
      again: attempt(),
    }),
    ({ shown, now, bytes, named }) => {
      setChecked(false)

      loop.request(
        shown,
        samples,
        (name) => jobFor(contract, now, name, bytes),
        named ? jobFor(contract, now, shown, bytes, true) : undefined,
      )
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

const nodesAmong = (parts: ReturnType<typeof partsOf>, ids: ReadonlyArray<string>) =>
  ids.flatMap((id): ReadonlyArray<NodePart> => {
    const part = parts.get(id)

    return part?.kind === "node" ? [part] : []
  })

const withName = (template: FormTemplate, id: string, name: string) =>
  nodesAmong(partsOf(template), [id]).reduce(
    (now, part) => replaceNode(now, { ...part.value, name }),
    template,
  )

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
  const onMasters = createMemo(() => partsOnMasters(parts()))
  const view = createView()
  const images = createImages(input, template)
  const pages = createPages(input, engine, template, images.bytes, view.names)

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

  const deskOf = (id: string): Desk => (onMasters().has(id) ? "masters" : "design")

  /**
   * Chooses parts and shows the pages they are worked on: those of the content or the masters. For a
   * part that was only just added, the caller says where it stands.
   */
  const choose = (ids: ReadonlyArray<string>, desk: Desk = deskOf(ids[0] ?? "")) => {
    setChosen(ids)

    if (ids.length > 0 && view.desk() !== "source") view.setDesk(desk)
  }

  const insert = (nodes: ReadonlyArray<TemplateNode>, spot: Spot, first: Change = (now) => now) => {
    const within = withinOf(parts(), spot.container)

    if (within === undefined) return

    const standing = nodes.map((node) =>
      node.kind === "ellipse" && !canStand(node, within) ? framed(template(), node) : node,
    )

    change((now) => insertNodes(first(now), spot, standing))
    choose(
      standing.map((node) => node.id),
      deskOf(spot.container),
    )
  }

  const listsOf = (id: string | null) => parts().get(id ?? "")?.lists ?? []

  const nextSpot = (): Spot => {
    const last = selection().at(-1)

    const master =
      view.desk() === "masters" && masterOf(parts(), last) === undefined
        ? template().sections.flatMap((section) => section.masters)[0]
        : undefined

    return master === undefined
      ? spotAfter(template(), parts(), last)
      : { container: master.id, index: master.children.length }
  }

  /** The chosen parts that have letters of their own. */
  const lettered = () => nodesAmong(parts(), selection()).filter((part) => hasLetters(part.value))

  const letterIds = () => lettered().map((part) => part.id)

  /** The group that is chosen, when nothing else is. */
  const loneGroup = () => {
    const [part] = selection().length === 1 ? nodesAmong(parts(), selection()) : []

    return part?.value.kind === "group" ? part : undefined
  }

  const outerNodes = () => outermost(parts(), selection()).map((part) => part.value)

  const remove = (ids: ReadonlyArray<string>) => {
    const first = parts().get(ids[0] ?? "")
    change((now) => removeParts(now, new Set(ids)))
    choose(first === undefined || first.parent === null ? [] : [first.parent])
  }

  /** Puts copies of a clip into the form, with the named styles it brings along. */
  const place = (clip: Clip, spot: Spot = nextSpot()) =>
    insert(copiesOf(template(), clip.nodes), spot, (now) => withStylesOf(now, clip))

  const copy = () => {
    const nodes = outerNodes()

    if (nodes.length > 0) input.clipboard.keep(clipOf(template(), nodes))
  }

  const making = (spot: Spot) => ({
    contract,
    template: template(),
    lists: listsIn(parts(), spot.container),
  })

  const problems = createMemo((): ReadonlyArray<Problem> => {
    const names = new Set(images.list().map((image) => image.name))

    const found: ReadonlyArray<Problem> = [
      ...checkTemplate(contract, template(), names),
      ...[...pages.found()].flatMap(([sample, list]) => list.map((one) => ({ ...one, sample }))),
    ]

    // What repeats on every page has its problem on every page, and is said once.
    return [...new Map(found.map((problem) => [JSON.stringify(problem), problem])).values()]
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
    view,
    formId: input.stored.id,
    starters: input.fields.starters,
    onMasters,
    select: choose,
    /** Whether the pages are shown to work on, and not a finished PDF or the source. */
    onPages: () => view.desk() === "design" || view.desk() === "masters",
    /** Chooses every part of the desk that is shown. A group stands for what is in it. */
    chooseAll: () => {
      const here = [...parts().values()].flatMap((part) =>
        part.kind === "node" && deskOf(part.id) === view.desk() ? [part.id] : [],
      )

      choose(outermost(parts(), here).map((part) => part.id))
    },
    /** Shows another desk. What is chosen on the pages it does not show is let go. */
    open: (desk: Desk) => {
      if (desk === "pdf") setChosen([])
      else if (desk !== "source") setChosen((now) => now.filter((id) => deskOf(id) === desk))
      view.setDesk(desk)
    },
    lettered,
    loneGroup,
    /** Changes the letters of the chosen parts, or of the form when none is chosen. */
    restyle: <Key extends keyof TextStyleChange>(
      key: Key,
      value: TextStyleChange[Key] | undefined,
      tag: string = key,
    ) => {
      const ids = letterIds()

      if (ids.length === 0 && selection().length > 0) return
      change((now) => restyle(now, ids, key, value), `${ids.join()}:${tag}`)
    },
    follow: (style: string | undefined) => change((now) => follow(now, letterIds(), style)),
    underline: (on: boolean) => change((now) => underline(now, letterIds(), on)),
    sizeAlike: (size: Alike) => change((now) => sizeAlike(now, selection(), size, rects())),
    restack: (layer: Layer) => change((now) => restack(now, selection(), layer)),
    /** Keeps parts in the form without printing them, or prints them again. */
    hide: (ids: ReadonlyArray<string>, hidden: boolean) =>
      change((now) =>
        nodesAmong(parts(), ids).reduce(
          (next, part) => replaceNode(next, put(part.value, "hidden", hidden ? true : undefined)),
          now,
        ),
      ),
    copy,
    cut: () => {
      copy()
      remove(selection())
    },
    mayPaste: () => input.clipboard.clip() !== null,
    paste: () => {
      const clip = input.clipboard.clip()

      if (clip !== null) place({ ...clip, nodes: besideOriginal(clip.nodes) })
    },
    /** Gives the chosen parts one name, under which other forms find them. */
    makeBlock: (name: string) => {
      const desk = deskOf(selection()[0] ?? "")

      const made =
        loneGroup() === undefined
          ? groupNodes(template(), selection(), rects())
          : { template: template(), group: selection()[0]! }

      if (made === undefined) return
      change(() => withName(made.template, made.group, name))
      choose([made.group], desk)
    },
    steps: () => [...history().past, history().present, ...history().future],
    step: () => history().past.length,
    goTo: (step: number) => setHistory((now) => goTo(now, step)),
    /** Chooses the part a problem names: a column or a style stands inside another part. */
    reveal: (id: string | null) => {
      const holder = [...parts().values()].find(
        (part) =>
          part.id === id ||
          (part.kind === "node" &&
            part.value.kind === "table" &&
            part.value.columns.some((column) => column.id === id)),
      )

      choose(holder === undefined ? [] : [holder.id])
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
      if (item.kind === "block") {
        place(item.clip, spot)

        return
      }

      const node =
        item.kind === "object"
          ? makeObject(item.object, making(spot))
          : nodeForField(making(spot), item.path)

      if (node !== undefined) insert([node], spot)
    },
    addSection: (name: string) => {
      const section = makeSection(template(), name)
      change((now) => ({ ...now, sections: [...now.sections, section] }))
      choose([section.id], "design")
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
      choose([master.id], "masters")
    },
    group: () => {
      const made = groupNodes(template(), selection(), rects())

      if (made === undefined) return
      change(() => made.template)
      choose([made.group], deskOf(selection()[0] ?? ""))
    },
    ungroup: (id: string) => {
      const part = parts().get(id)
      const freed = part?.kind === "node" ? childrenOf(part.value).map((child) => child.id) : []
      change((now) => ungroup(now, id))
      choose(freed)
    },
    arrange: (id: string, layout: GroupNode["layout"]) =>
      change((now) => arrangeGroup(now, id, layout, rects())),
    remove,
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
