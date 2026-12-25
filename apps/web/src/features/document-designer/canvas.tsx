import type { JSX } from "@solidjs/web"
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js"
import type { RenderPreview } from "../../../../../framework/platform/document-engine/mod.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { VisuallyHidden } from "../../ui/primitives/visually-hidden.tsx"
import { enclosed } from "./arrange.ts"
import {
  type Boxes,
  boxOf,
  contentArea,
  type Guide,
  type Handle,
  handlesOf,
  nodeAt,
  pageSections,
  resized,
  sidesOf,
} from "./geometry.ts"
import {
  banding,
  type Banding,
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
import { masterOf, masterOn } from "./masters.ts"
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
import { useKindName } from "./names.ts"
import { Rulers, rulerSize } from "./rulers.tsx"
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
  const onMasters = () => designer.view.desk() === "masters"

  /** The boxes of the parts this desk works on: the content, or what repeats on its pages. */
  const boxes = createMemo((): Boxes => {
    const standing = designer.onMasters()

    return designer.boxes().filter((box) => standing.has(box.node) === onMasters())
  })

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

  /** The master page that takes what is put on a page. */
  const masterAt = (page: number) => {
    const section = designer.template().sections.find(({ id }) => id === sections()[page - 1])
    const preferred = masterOf(designer.parts(), designer.selection()[0])
    const master = section && masterOn(section, sections(), page, preferred)

    if (master === undefined) return undefined
    const { width, height } = pages()[page - 1]!

    return { id: master.id, count: master.children.length, sheet: { x: 0, y: 0, width, height } }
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
    boxes: boxes(),
    parts: designer.parts(),
    sections: sections(),
    areaOf,
    ...(onMasters() ? { masterAt } : undefined),
  })

  /** The page itself: its master page, or the section whose content it shows. */
  const choosePage = (page: number) => {
    const id = onMasters() ? masterAt(page)?.id : sections()[page - 1]
    designer.select(id === undefined ? [] : [id])
  }

  const hold = (page: number, under: string, start: Point) => {
    const parts = heldParts(designer.parts(), designer.selection(), under)

    if (!parts.some((part) => designer.selection().includes(part.id))) designer.select([under])

    if (designer.mayDesign) setGesture({ kind: "move", page, start, under, parts })
  }

  const press = (page: number, event: PointerEvent) => {
    if (event.button !== 0) return
    const start = pointOn(page, event)
    const under = nodeAt(boxes(), designer.parts(), page, start)

    if (under === undefined) setGesture({ kind: "band", page, start })
    else if (event.shiftKey) designer.toggle(under)
    else hold(page, under, start)
  }

  const pullOf = (page: number, event: PointerEvent): Pull => {
    const over = pageUnder(event, page)

    return {
      point: pointOn(page, event),
      over: { page: over, point: pointOn(over, event) },
      free: event.altKey || !designer.view.snaps(),
    }
  }

  const intended = (now: Gesture, pull: Pull) => {
    if (now.kind === "band") return banding(now, pull)

    return now.kind === "move" ? moving(scene(), now, pull) : sizing(now, pull)
  }

  const move = (page: number, event: PointerEvent) => {
    const now = gesture()
    designer.view.setCursor({ page, ...pointOn(page, event) })

    if (now === null) {
      setHovered(nodeAt(boxes(), designer.parts(), page, pointOn(page, event)))

      return
    }

    const pull = pullOf(now.page, event)
    setIntent(intended(now, pull))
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

    if (rect === undefined || node === undefined) return
    // A near side moves the start of the node with it.
    const by = { x: rect.x - now.rect.x, y: rect.y - now.rect.y }

    designer.change((template) =>
      now.part.value.at === undefined
        ? replaceNode(template, node)
        : nudge(replaceNode(template, node), [node.id], () => by),
    )
  }

  const finishBand = (now: Banding, { rect }: Intent) => {
    if (rect === undefined) choosePage(now.page)
    else designer.select(enclosed(boxes(), designer.parts(), now.page, rect))
  }

  const finish = (now: Gesture, meant: Intent) => {
    if (now.kind === "band") finishBand(now, meant)
    else if (now.kind === "move") finishMove(now, meant)
    else finishSize(now, meant)
  }

  const release = () => {
    const now = gesture()
    const meant = intent()
    abandon()

    if (now !== null) finish(now, meant ?? nothing(now.page))
  }

  return {
    pages,
    sheets,
    boxes,
    onMasters,
    hovered,
    /** What the gesture would do on a page, or nothing while there is none there. */
    intentOn: (page: number) => {
      const now = intent()

      return now?.page === page ? now : undefined
    },
    isBanding: () => gesture()?.kind === "band",
    areaOf,
    press,
    move,
    release,
    abandon,
    leave: () => {
      setHovered(undefined)
      designer.view.setCursor(null)
    },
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
  left: styles.handleAcross,
  right: styles.handleAcross,
  top: styles.handleDown,
  bottom: styles.handleDown,
  corner: styles.handleFalling,
  top_left: styles.handleFalling,
  top_right: styles.handleRising,
  bottom_left: styles.handleRising,
}

const middle = (start: number, size: number, near: boolean, along: boolean) =>
  along ? start + (near ? 0 : size) : start + size / 2

const handlePoint = (handle: Handle, rect: Rect): Point => {
  const { left, top, wide, high } = sidesOf(handle)

  return {
    x: middle(rect.x, rect.width, left, wide),
    y: middle(rect.y, rect.height, top, high),
  }
}

const roundedSize = ({ width, height }: Rect) =>
  [width, height].map((value) => Math.round(value * 10) / 10).join(" × ")

/** The frame around a chosen node, where it is or where it would go, with its handles. */
function Chosen(props: {
  readonly id: string
  readonly page: number
  readonly scale: number
  readonly pointer: Pointer
}) {
  const designer = useDesigner()
  const kind = useKindName()
  const box = () => boxOf(props.pointer.boxes(), props.id, props.page)
  const intent = () => props.pointer.intentOn(props.page) ?? nothing(props.page)

  const rect = () => {
    const now = box()

    if (now === undefined) return undefined
    const { rect: sized, by } = intent()

    return sized === undefined || props.pointer.isBanding() ? shifted(now, by) : sized
  }

  /** The size is said only while it changes: at rest it would cover what lies below. */
  const isPulled = () => {
    const { rect: sized, by } = intent()

    return !props.pointer.isBanding() && (sized !== undefined || by.x !== 0 || by.y !== 0)
  }

  const part = () => {
    const now = designer.selected()

    return designer.mayDesign && now?.kind === "node" ? now : undefined
  }

  return (
    <Show when={rect()}>
      {(place) => (
        <>
          <div class={styles.outlineChosen} style={placeAt(place(), props.scale)}>
            <Show when={designer.selected()}>
              {(only) => <span class={styles.chosenName}>{kind(only())}</span>}
            </Show>
            <Show when={isPulled()}>
              <span class={styles.chosenSize}>{roundedSize(place())} mm</span>
            </Show>
          </div>
          <Show when={part()}>
            {(node) => (
              <For each={handlesOf(node())}>
                {(handle) => (
                  <div
                    class={[styles.handle, handleStyles[handle]]}
                    data-handle={handle}
                    style={{
                      left: `${handlePoint(handle, place()).x * props.scale - 5}px`,
                      top: `${handlePoint(handle, place()).y * props.scale - 5}px`,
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

const outlinePath = (boxes: Boxes, scale: number) =>
  boxes
    .map(({ x, y, width, height }) => {
      const across = Math.round(width * scale)

      return `M${Math.round(x * scale) + 0.5} ${Math.round(y * scale) + 0.5}h${across}v${Math.round(height * scale)}h${-across}z`
    })
    .join("")

interface SheetProps {
  readonly page: Page
  readonly number: number
  readonly scale: number
  readonly pointer: Pointer
}

/** Where every part of the page begins and ends, also one that prints nothing by itself. */
function Edges(props: SheetProps) {
  const designer = useDesigner()

  const paths = createMemo(() => {
    const here = props.pointer.boxes().filter((box) => box.page === props.number)

    const isGroup = (id: string) => {
      const part = designer.parts().get(id)

      return part?.kind === "node" && part.value.kind === "group"
    }

    return {
      groups: outlinePath(
        here.filter((box) => isGroup(box.node)),
        props.scale,
      ),
      parts: outlinePath(
        here.filter((box) => !isGroup(box.node)),
        props.scale,
      ),
    }
  })

  return (
    <svg class={styles.edges} aria-hidden="true">
      <path class={styles.edgeGroup} d={paths().groups} />
      <path class={styles.edgePart} d={paths().parts} />
    </svg>
  )
}

/** What lies under the chosen parts: the grid, the content laid back, the margins, the edges. */
function Underlay(props: SheetProps) {
  const { view } = useDesigner()
  const area = () => props.pointer.areaOf(props.number)

  return (
    <>
      <Show when={props.pointer.onMasters() && area()}>
        {(place) => <div class={styles.veil} style={placeAt(place(), props.scale)} />}
      </Show>
      <Show when={view.grid()}>
        <div
          class={styles.dots}
          style={{ "--grid": `${Number(view.gridSize()) * props.scale}px` }}
        />
      </Show>
      <Show when={area()}>
        {(place) => <div class={styles.margin} style={placeAt(place(), props.scale)} />}
      </Show>
      <Show when={view.edges()}>
        <Edges {...props} />
      </Show>
    </>
  )
}

function Overlay(props: SheetProps) {
  const designer = useDesigner()

  const hovered = () => {
    const id = props.pointer.hovered()

    return id === undefined || designer.selection().includes(id)
      ? undefined
      : boxOf(props.pointer.boxes(), id, props.number)
  }

  const intent = () => props.pointer.intentOn(props.number)
  const band = () => (props.pointer.isBanding() ? intent()?.rect : undefined)

  return (
    <>
      <Underlay {...props} />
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
      <Show when={band()}>
        {(area) => <div class={styles.band} style={placeAt(area(), props.scale)} />}
      </Show>
    </>
  )
}

function Sheet(props: SheetProps) {
  const designer = useDesigner()
  const { t } = useSpeech()

  const chosen = () => boxOf(props.pointer.boxes(), designer.selection()[0] ?? "", props.number)

  const cursor = () => {
    const now = designer.view.cursor()

    return now?.page === props.number ? now : undefined
  }

  return (
    <li class={designer.view.rulers() ? styles.ruled : styles.unruled}>
      <Show when={designer.view.rulers()}>
        <Rulers
          width={props.page.width}
          height={props.page.height}
          scale={props.scale}
          chosen={chosen()}
          cursor={cursor()}
        />
      </Show>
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
      <p class={styles.pageLabel}>
        {t("page")} {props.number}
      </p>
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

/** What stands beside the page inside the desk: the ruler, or the space around the page. */
const besidePage = (rulers: boolean) => (rulers ? rulerSize + 16 : 32)

export function Canvas() {
  const designer = useDesigner()
  const { t } = useSpeech()
  const desk = createWidth()
  const arrows = createArrows()
  const widest = () => Math.max(1, ...pointer.pages().map((page) => page.width))

  const scale = () => {
    const zoom = designer.view.zoom()

    if (zoom !== "fit") return Number(zoom) * pixels
    const room = desk.width() - besidePage(designer.view.rulers())

    return Math.min(pixels * 1.5, Math.max(pixels / 4, room / widest()))
  }

  const pointer = createPointer(scale)

  createEffect(scale, (now) => {
    designer.view.setScale(now / pixels)
  })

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
          <ol class={styles.pageList}>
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
