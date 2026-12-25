import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Icon } from "../../ui/icons/index.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { DockTabs } from "../../ui/primitives/dock-tabs.tsx"
import { useSpeech } from "./language.ts"
import { moveNode, type NodePart, type Part, partBeside, shiftPart, spotAfter } from "./model.ts"
import { partIcon, useKindName, usePartName } from "./names.ts"
import { useDesigner } from "./state.ts"

/** What the form is made of: the tree of its parts, and the order in which they are read. */

const flag = (value: boolean) => (value ? "true" : "false")

const addsToChoice = (event: MouseEvent) => event.shiftKey || event.ctrlKey || event.metaKey

interface Folds {
  readonly closed: (id: string) => boolean
  readonly fold: (id: string, closed: boolean) => void
}

/** The parts whose children are out of sight. A chosen part is always in sight. */
const createFolds = () => {
  const designer = useDesigner()
  const [closed, setClosed] = createSignal<ReadonlySet<string>>(new Set())

  const above = (id: string): ReadonlyArray<string> => {
    const parent = designer.parts().get(id)?.parent ?? null

    return parent === null ? [] : [parent, ...above(parent)]
  }

  createEffect(
    () => designer.selection().flatMap(above),
    (open) => {
      setClosed((now) => (open.some((id) => now.has(id)) ? now.difference(new Set(open)) : now))
    },
  )

  return {
    closed: (id: string) => closed().has(id),
    fold: (id: string, close: boolean) =>
      setClosed((now) => (close ? new Set([...now, id]) : now.difference(new Set([id])))),
    isShown: (part: Part) => !above(part.id).some((id) => closed().has(id)),
  }
}

function FoldMark(props: { readonly part: Part; readonly folds: Folds }) {
  const isClosed = () => props.folds.closed(props.part.id)

  return (
    <span
      class={styles.treeFold}
      aria-hidden="true"
      onClick={(event) => {
        event.stopPropagation()
        props.folds.fold(props.part.id, !isClosed())
      }}
    >
      <Icon name={isClosed() ? "disclosure.expand" : "disclosure.collapse"} size="sm" />
    </span>
  )
}

/** Keeps a part from printing, or prints it again. The Edit menu has the same command by name. */
function PrintMark(props: { readonly node: NodePart }) {
  const designer = useDesigner()
  const { t } = useSpeech()
  const hidden = () => props.node.value.hidden === true

  return (
    <button
      type="button"
      class={styles.treeEye}
      tabindex="-1"
      title={t("hide")}
      aria-label={t("hide")}
      aria-pressed={flag(hidden())}
      disabled={!designer.mayDesign}
      onClick={(event) => {
        event.stopPropagation()
        designer.hide([props.node.id], !hidden())
      }}
    >
      <Icon name={hidden() ? "action.hide" : "action.reveal"} size="sm" />
    </button>
  )
}

/** What a part is and is called, struck through while it is kept from printing. */
function PartLabel(props: { readonly part: Part }) {
  const name = usePartName()
  const isHidden = () => props.part.kind === "node" && props.part.value.hidden === true

  return (
    <>
      <Icon name={partIcon(props.part)} size="sm" />
      <span class={[styles.treeName, isHidden() && styles.unprinted]}>{name(props.part)}</span>
    </>
  )
}

function TreeRow(props: {
  readonly part: Part
  readonly isParent: boolean
  readonly folds: Folds
  readonly onDrop: () => void
}) {
  const designer = useDesigner()
  const name = usePartName()
  const kind = useKindName()
  const chosen = () => designer.selection().includes(props.part.id)
  const node = () => (props.part.kind === "node" ? props.part : undefined)

  return (
    <li
      role="treeitem"
      class={styles.treeRow}
      style={{ "--depth": String(props.part.depth) }}
      aria-label={[...new Set([name(props.part), kind(props.part)])].join(", ")}
      aria-level={props.part.depth + 1}
      aria-selected={flag(chosen())}
      aria-expanded={props.isParent ? flag(!props.folds.closed(props.part.id)) : undefined}
      aria-description={props.part.id}
      data-part={props.part.id}
      tabindex={chosen() ? "0" : "-1"}
      draggable={flag(designer.mayDesign && props.part.kind === "node")}
      onDragStart={() => designer.select([props.part.id])}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault()
        props.onDrop()
      }}
      onClick={(event) => {
        if (addsToChoice(event)) designer.toggle(props.part.id)
        else designer.select([props.part.id])
      }}
    >
      <Show when={props.isParent} fallback={<span class={styles.treeFold} />}>
        <FoldMark part={props.part} folds={props.folds} />
      </Show>
      <PartLabel part={props.part} />
      <Show when={node()}>{(part) => <PrintMark node={part()} />}</Show>
    </li>
  )
}

const removing = new Set(["Delete", "Backspace"])

const directions = new Map([
  ["ArrowUp", -1],
  ["ArrowDown", 1],
  ["Home", Number.NEGATIVE_INFINITY],
  ["End", Number.POSITIVE_INFINITY],
])

/** Whether an arrow key closes a part. */
const foldKeys = new Map([
  ["ArrowLeft", true],
  ["ArrowRight", false],
])

function StructureTab() {
  const designer = useDesigner()
  const { t } = useSpeech()
  const folds = createFolds()
  const rows = createMemo(() => [...designer.parts().values()].filter(folds.isShown))

  const parents = createMemo(
    () => new Set([...designer.parts().values()].flatMap(({ parent }) => parent ?? [])),
  )

  let tree: HTMLUListElement | undefined

  const focusRow = (id: string) =>
    tree?.querySelector<HTMLElement>(`[data-part="${CSS.escape(id)}"]`)?.focus()

  const shiftChosen = (by: number) => {
    const id = designer.selection().at(-1)

    if (id !== undefined) designer.change((template) => shiftPart(template, id, by < 0 ? -1 : 1))
  }

  const chooseBeside = (by: number) => {
    const next = partBeside(rows(), designer.selection().at(-1), by)

    if (next === undefined) return
    designer.select([next.id])
    focusRow(next.id)
  }

  /** Left closes a part and right opens it, as in every tree. */
  const foldChosen = (event: KeyboardEvent) => {
    const id = designer.selection().at(-1) ?? ""
    const close = foldKeys.get(event.key)

    if (close === undefined || !parents().has(id)) return
    event.preventDefault()
    folds.fold(id, close)
  }

  /** Arrows walk through the parts; with Alt they move the chosen one. */
  const walk = (event: KeyboardEvent) => {
    const by = directions.get(event.key)

    // The row is about to go, and the focus would go with it.
    if (removing.has(event.key)) tree?.focus()

    if (by === undefined) {
      foldChosen(event)

      return
    }

    event.preventDefault()

    if (event.altKey) shiftChosen(by)
    else chooseBeside(by)
  }

  const dropOn = (target: string) => {
    const item = designer.dragged()
    const spot = spotAfter(designer.template(), designer.parts(), target)

    if (item !== null) {
      designer.add(item, spot)

      return
    }

    const id = designer.selection()[0]

    if (id !== undefined && id !== target) {
      designer.change((template) => moveNode(template, id, spot))
    }
  }

  return (
    <ul
      ref={(element) => {
        tree = element
      }}
      class={styles.tree}
      role="tree"
      aria-label={t("structure")}
      aria-multiselectable="true"
      tabindex={designer.selection().length === 0 ? "0" : "-1"}
      onKeyDown={walk}
    >
      <For each={rows()} keyed={(part) => part.id}>
        {(part) => (
          <TreeRow
            part={part()}
            isParent={parents().has(part().id)}
            folds={folds}
            onDrop={() => dropOn(part().id)}
          />
        )}
      </For>
    </ul>
  )
}

const silent = new Set<NodePart["value"]["kind"]>([
  "group",
  "line",
  "ellipse",
  "space",
  "page_break",
])

/** The order of the content is the order in the PDF, so moving a part here moves it there. */
function ReadingTab() {
  const designer = useDesigner()
  const { t } = useSpeech()
  const name = usePartName()

  const spoken = createMemo(() =>
    [...designer.parts().values()].flatMap((part) =>
      part.kind === "node" && !silent.has(part.value.kind) && !designer.onMasters().has(part.id)
        ? [part]
        : [],
    ),
  )

  const shift = (id: string, by: -1 | 1) =>
    designer.change((template) => shiftPart(template, id, by))

  return (
    <>
      <p class={styles.note}>{t("readingNote")}</p>
      <ol class={styles.list}>
        <For each={spoken()} keyed={(part) => part.id}>
          {(part, index) => (
            <li class={styles.itemBar}>
              <span class={styles.readingNumber}>{index() + 1}</span>
              <button
                type="button"
                class={[
                  styles.row,
                  designer.selection().includes(part().id) ? styles.current : styles.resting,
                ]}
                onClick={() => designer.select([part().id])}
              >
                {name(part())}
              </button>
              <Show when={designer.mayDesign}>
                <Button
                  iconOnly
                  size="compact"
                  variant="ghost"
                  aria-label={`${t("moveUp")}: ${name(part())}`}
                  onClick={() => shift(part().id, -1)}
                >
                  <Icon name="direction.up" size="sm" />
                </Button>
                <Button
                  iconOnly
                  size="compact"
                  variant="ghost"
                  aria-label={`${t("moveDown")}: ${name(part())}`}
                  onClick={() => shift(part().id, 1)}
                >
                  <Icon name="direction.down" size="sm" />
                </Button>
              </Show>
            </li>
          )}
        </For>
      </ol>
    </>
  )
}

export function StructureDock() {
  const { t } = useSpeech()

  return (
    <DockTabs
      label={t("outline")}
      items={[
        { value: "structure", label: t("structure"), content: () => <StructureTab /> },
        { value: "reading", label: t("readingOrder"), content: () => <ReadingTab /> },
      ]}
    />
  )
}
