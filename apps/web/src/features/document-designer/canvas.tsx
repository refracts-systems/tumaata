import type { JSX } from "@solidjs/web"
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js"
import type { RenderPreview } from "../../../../../framework/platform/document-engine/mod.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { VisuallyHidden } from "../../ui/primitives/visually-hidden.tsx"
import {
  boxOf,
  contentArea,
  type Guide,
  type Handle,
  handlesOf,
  nodeAt,
  pageSections,
  resized,
} from "./geometry.ts"
import {
  dropping,
  type Gesture,
  heldParts,
  type Intent,
  type Moving,
  moving,
  nothing,
  type Pull,
  type Scene,
  shifted,
  type Sizing,
  sizing,
} from "./gesture.ts"
import { useSpeech } from "./language.ts"
import {
  isPlaced,
  moveNode,
  type NodePart,
  nudge,
  type Point,
  type Rect,
  replaceNode,
  shiftPart,
  siblings,
} from "./model.ts"
import { useDesigner } from "./state.ts"

/** Pixels in a millimetre at 100%. */
const pixels = 96 / 25.4

type Page = RenderPreview["pages"][number]

const placeAt = (rect: Rect, scale: number): JSX.CSSProperties => ({
  left: `${rect.x * scale}px`,
  top: `${rect.y * scale}px`,
  width: `${rect.width * scale}px`,
  height: `${rect.height * scale}px`,
})

/** The page as an image, so nothing in it can run or clash with the application. */
function PageImage(props: { readonly svg: string }) {
  const [url, setUrl] = createSignal<string | undefined>(undefined)

  createEffect(
    () => props.svg,
    (svg) => {
      const next = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }))
      setUrl(next)

      return () => URL.revokeObjectURL(next)
    },
  )

  return <img class={styles.sheetImage} src={url()} alt="" draggable="false" />
}

/** Follows the pointer over the pages: hover, choose, move, size, and drop. */
const createPointer = (scale: () => number) => {
  const designer = useDesigner()
  const pages = () => designer.pages.preview()?.pages ?? []
  const sheets = new Map<number, HTMLElement>()
  const [hovered, setHovered] = createSignal<string | undefined>(undefined)
  const [gesture, setGesture] = createSignal<Gesture | null>(null)
  const [intent, setIntent] = createSignal<Intent | null>(null)

  const sections = createMemo(() =>
    pageSections(designer.boxes(), designer.parts(), pages().length),
  )

  const areaOf = (page: number) => {
    const id = sections()[page - 1]
    const height = pages()[page - 1]?.height

    return id === undefined || height === undefined
      ? undefined
      : contentArea(designer.parts().get(id), height)
  }

  const pointOn = (page: number, event: MouseEvent): Point => {
    const sheet = sheets.get(page)?.getBoundingClientRect()

    if (sheet === undefined) return { x: 0, y: 0 }

    return { x: (event.clientX - sheet.left) / scale(), y: (event.clientY - sheet.top) / scale() }
  }

  /** The page under the pointer, which may be another than the one where the drag began. */
  const pageUnder = (event: MouseEvent, otherwise: number) =>
    [...sheets].find(([, element]) => {
      const { top, bottom } = element.getBoundingClientRect()

      return event.clientY >= top && event.clientY <= bottom
    })?.[0] ?? otherwise

  const abandon = () => {
    setGesture(null)
    setIntent(null)
  }

  const scene = (): Scene => ({
    boxes: designer.boxes(),
    parts: designer.parts(),
    sections: sections(),
    areaOf,
  })

  const chooseSection = (page: number) => {
    const section = sections()[page - 1]
    designer.select(section === undefined ? [] : [section])
  }

  const hold = (page: number, under: string, start: Point) => {
    const parts = heldParts(designer.parts(), designer.selection(), under)

    if (!parts.some((part) => designer.selection().includes(part.id))) designer.select([under])

    if (designer.mayDesign) setGesture({ kind: "move", page, start, under, parts })
  }

  const press = (page: number, event: PointerEvent) => {
    if (event.button !== 0) return
    const start = pointOn(page, event)
    const under = nodeAt(designer.boxes(), designer.parts(), page, start)

    if (under === undefined) chooseSection(page)
    else if (event.shiftKey) designer.toggle(under)
    else hold(page, under, start)
  }

  const pullOf = (page: number, event: PointerEvent): Pull => {
    const over = pageUnder(event, page)

    return {
      point: pointOn(page, event),
      over: { page: over, point: pointOn(over, event) },
      free: event.altKey,
    }
  }

  const move = (page: number, event: PointerEvent) => {
    const now = gesture()

    if (now === null) {
      setHovered(nodeAt(designer.boxes(), designer.parts(), page, pointOn(page, event)))

      return
    }

    const pull = pullOf(now.page, event)
    setIntent(now.kind === "move" ? moving(scene(), now, pull) : sizing(now, pull))
  }

  const finishMove = (now: Moving, { drop, by }: Intent) => {
    if (drop !== undefined) {
      const id = now.parts[0]!.id
      designer.change((template) => moveNode(template, id, drop.spot))
    } else if (by.x === 0 && by.y === 0) {
      // A press without a move is a click: it chooses the innermost node.
      designer.select([now.under])
    } else {
      const ids = now.parts.map((part) => part.id)
      designer.change((template) => nudge(template, ids, () => by))
    }
  }

  const finishSize = (now: Sizing, { rect }: Intent) => {
    const node = rect === undefined ? undefined : resized(now.part, rect, now.handle)

    if (node !== undefined) designer.change((template) => replaceNode(template, node))
  }

  const finish = (now: Gesture, meant: Intent) =>
    now.kind === "move" ? finishMove(now, meant) : finishSize(now, meant)

  const release = () => {
    const now = gesture()
    const meant = intent()
    abandon()

    if (now !== null) finish(now, meant ?? nothing(now.page))
  }

  return {
    pages,
    sheets,
    hovered,
    intent,
    areaOf,
    press,
    move,
    release,
    abandon,
    leave: () => setHovered(undefined),
    size: (page: number, part: NodePart, handle: Handle, rect: Rect, event: PointerEvent) =>
      setGesture({ kind: "size", page, start: pointOn(page, event), part, handle, rect }),
    dragOver: (page: number, event: DragEvent) => {
      if (designer.dragged() === null) return
      event.preventDefault()
      setIntent({ ...nothing(page), drop: dropping(scene(), page, pointOn(page, event)) })
    },
    dropped: (event: DragEvent) => {
      const item = designer.dragged()
      const drop = intent()?.drop
      event.preventDefault()
      abandon()

      if (item !== null && drop !== undefined) designer.add(item, drop.spot)
    },
  }
}

type Pointer = ReturnType<typeof createPointer>

const handleStyles: Record<Handle, string> = {
  right: styles.handleRight,
  bottom: styles.handleBottom,
  corner: styles.handleCorner,
}

const handlePoint: Record<Handle, (rect: Rect) => Point> = {
  right: (rect) => ({ x: rect.x + rect.width, y: rect.y + rect.height / 2 }),
  bottom: (rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height }),
  corner: (rect) => ({ x: rect.x + rect.width, y: rect.y + rect.height }),
}

/** The frame around a chosen node, where it is or where it would go, with its handles. */
function Chosen(props: {
  readonly id: string
  readonly page: number
  readonly scale: number
  readonly pointer: Pointer
}) {
  const designer = useDesigner()
  const box = () => boxOf(designer.boxes(), props.id, props.page)

  const intent = () => {
    const now = props.pointer.intent()

    return now?.page === props.page ? now : nothing(props.page)
  }

  const rect = () => {
    const now = box()

    return now === undefined ? undefined : (intent().rect ?? shifted(now, intent().by))
  }

  const part = () => {
    const now = designer.selected()

    return designer.mayDesign && now?.kind === "node" ? now : undefined
  }

  return (
    <Show when={rect()}>
      {(place) => (
        <>
          <div class={styles.outlineChosen} style={placeAt(place(), props.scale)} />
          <Show when={part()}>
            {(node) => (
              <For each={handlesOf(node())}>
                {(handle) => (
                  <div
                    class={[styles.handle, handleStyles[handle]]}
                    data-handle={handle}
                    style={{
                      left: `${handlePoint[handle](place()).x * props.scale - 6}px`,
                      top: `${handlePoint[handle](place()).y * props.scale - 6}px`,
                    }}
                    onPointerDown={(event) => {
                      event.stopPropagation()
                      event.currentTarget.parentElement?.setPointerCapture(event.pointerId)
                      props.pointer.size(props.page, node(), handle, place(), event)
                    }}
                  />
                )}
              </For>
            )}
          </Show>
        </>
      )}
    </Show>
  )
}

const guideRect = (guide: Guide, page: Page): Rect =>
  guide.axis === "x"
    ? { x: guide.at, y: 0, width: 0, height: page.height }
    : { x: 0, y: guide.at, width: page.width, height: 0 }

function Overlay(props: {
  readonly page: Page
  readonly number: number
  readonly scale: number
  readonly pointer: Pointer
}) {
  const designer = useDesigner()

  const hovered = () => {
    const id = props.pointer.hovered()

    return id === undefined || designer.selection().includes(id)
      ? undefined
      : boxOf(designer.boxes(), id, props.number)
  }

  const intent = () => {
    const now = props.pointer.intent()

    return now?.page === props.number ? now : undefined
  }

  return (
    <>
      <Show when={props.pointer.areaOf(props.number)}>
        {(area) => <div class={styles.margin} style={placeAt(area(), props.scale)} />}
      </Show>
      <Show when={hovered()}>
        {(box) => <div class={styles.outlineHover} style={placeAt(box(), props.scale)} />}
      </Show>
      <For each={designer.selection()}>
        {(id) => <Chosen id={id} page={props.number} scale={props.scale} pointer={props.pointer} />}
      </For>
      <For each={intent()?.guides ?? []}>
        {(guide) => (
          <div class={styles.guide} style={placeAt(guideRect(guide, props.page), props.scale)} />
        )}
      </For>
      <Show when={intent()?.drop}>
        {(drop) => <div class={styles.dropLine} style={placeAt(drop().mark, props.scale)} />}
      </Show>
    </>
  )
}

function Sheet(props: {
  readonly page: Page
  readonly number: number
  readonly scale: number
  readonly pointer: Pointer
}) {
  const { t } = useSpeech()

  return (
    <li>
      <p class={styles.pageLabel}>
        {t("page")} {props.number}
      </p>
      <div
        class={styles.sheet}
        style={{
          width: `${props.page.width * props.scale}px`,
          height: `${props.page.height * props.scale}px`,
        }}
      >
        <PageImage svg={props.page.svg} />
        <div
          class={styles.surface}
          data-page={props.number}
          ref={(element) => {
            props.pointer.sheets.set(props.number, element)
          }}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            props.pointer.press(props.number, event)
          }}
          onPointerMove={(event) => props.pointer.move(props.number, event)}
          onPointerUp={() => props.pointer.release()}
          onPointerCancel={() => props.pointer.abandon()}
          onPointerLeave={() => props.pointer.leave()}
          onDragOver={(event) => props.pointer.dragOver(props.number, event)}
          onDragLeave={() => props.pointer.abandon()}
          onDrop={(event) => props.pointer.dropped(event)}
        >
          <Overlay {...props} />
        </div>
      </div>
    </li>
  )
}

const steps = new Map<string, Point>([
  ["ArrowLeft", { x: -1, y: 0 }],
  ["ArrowRight", { x: 1, y: 0 }],
  ["ArrowUp", { x: 0, y: -1 }],
  ["ArrowDown", { x: 0, y: 1 }],
])

/** Arrow keys slide a node with a fixed place, and change the order of one that flows. */
const createArrows = () => {
  const designer = useDesigner()

  const step = (part: NodePart, { x, y }: Point, size: number) => {
    const ids = designer.selection()

    if (isPlaced(part.within)) {
      const by = { x: x * size, y: y * size }
      designer.change((template) => nudge(template, ids, () => by), `nudge:${ids.join()}`)
    } else {
      designer.change((template) => shiftPart(template, part.id, x + y < 0 ? -1 : 1))
    }
  }

  return (event: KeyboardEvent) => {
    const way = steps.get(event.key)
    const [part] = siblings(designer.parts(), designer.selection())

    if (way === undefined || part === undefined) return
    event.preventDefault()
    step(part, way, event.shiftKey ? 5 : 1)
  }
}

/** The width of the desk, which "fit width" follows. */
const createWidth = () => {
  const [width, setWidth] = createSignal(800)
  let element: HTMLElement | undefined

  onSettled(() => {
    if (element === undefined) return undefined
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 800))
    observer.observe(element)

    return () => observer.disconnect()
  })

  return {
    width,
    ref: (next: HTMLElement) => {
      element = next
    },
  }
}

export function Canvas(props: { readonly zoom: number | "fit" }) {
  const designer = useDesigner()
  const { t } = useSpeech()
  const desk = createWidth()
  const arrows = createArrows()
  const widest = () => Math.max(1, ...pointer.pages().map((page) => page.width))

  const scale = () =>
    props.zoom === "fit"
      ? Math.min(pixels * 1.5, Math.max(pixels / 4, desk.width() / widest()))
      : props.zoom * pixels

  const pointer = createPointer(scale)

  return (
    <div
      class={styles.pages}
      ref={desk.ref}
      role="region"
      tabindex="0"
      aria-label={t("pages")}
      aria-describedby="designer-shortcuts"
      onKeyDown={arrows}
    >
      <div id="designer-shortcuts">
        <VisuallyHidden>{t("shortcuts")}</VisuallyHidden>
      </div>
      <Show
        when={designer.pages.status() !== "failed"}
        fallback={
          <div role="alert" class={styles.waiting}>
            <p>{t("engineFailed")}</p>
            <Button onClick={() => designer.pages.retry()}>{t("retry")}</Button>
          </div>
        }
      >
        <Show
          when={pointer.pages().length > 0}
          fallback={
            <p role="status" class={styles.waiting}>
              {t("loadingEngine")}
            </p>
          }
        >
          <ol class={[styles.tree, styles.pageList]}>
            <For each={pointer.pages()} keyed={false}>
              {(page, index) => (
                <Sheet page={page()} number={index + 1} scale={scale()} pointer={pointer} />
              )}
            </For>
          </ol>
        </Show>
      </Show>
    </div>
  )
}
