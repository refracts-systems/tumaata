import { createEffect, For, Show } from "solid-js"
import { formDesigner } from "../../ui/foundations/form-designer.ts"
import { simpleForm as styles } from "../../ui/foundations/simple-form.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { VisuallyHidden } from "../../ui/primitives/visually-hidden.tsx"
import { simpleLimits } from "../../../../../framework/foundation/document-template/mod.ts"
import { useSpeech } from "./language.ts"
import { createWidth, DrawnPages, type Page, PageImage, pixels, placeAt } from "./sheet.tsx"
import type { Block, Spot } from "./simple-blocks.ts"
import { useBlockName } from "./simple-names.ts"
import { useSimple } from "./simple-state.ts"
import { BlockTools } from "./simple-tools.tsx"

/** The printed page, whose blocks are chosen, dragged, and changed where they stand. */

const panelWidth = 320

const steps = new Map<string, -1 | 1>([
  ["ArrowUp", -1],
  ["ArrowLeft", -1],
  ["ArrowDown", 1],
  ["ArrowRight", 1],
])

/** Takes what is dragged over a block of the same list to the place of that block. */
const createDrag = () => {
  const editor = useSimple()

  const held = () => {
    const block = editor.dragged()

    return block !== null && "index" in block ? block : undefined
  }

  const target = (block: Block) => {
    const from = held()

    return "index" in block && from?.kind === block.kind ? { ...from, to: block.index } : undefined
  }

  return {
    mayDrag: (block: Block) => editor.mayDesign && "index" in block,
    over: (block: Block, event: DragEvent) => {
      if (target(block) !== undefined) event.preventDefault()
    },
    drop: (block: Block, event: DragEvent) => {
      const move = target(block)
      event.preventDefault()
      editor.drag(null)

      if (move === undefined) return

      if (move.kind === "columns") editor.showColumn(move.index, true, move.to)
      else editor.move(move.kind, move.index, move.to)
    },
  }
}

interface SpotProps {
  readonly spot: Spot
  readonly page: Page
  readonly scale: number
}

/** The tools stand under their block, and never past the side of the page. */
const underBlock = ({ spot, page, scale }: SpotProps) => ({
  left: `${Math.max(0, Math.min(spot.rect.x, page.width - panelWidth / scale)) * scale}px`,
  top: `${(spot.rect.y + spot.rect.height) * scale + 8}px`,
})

function BlockSpot(props: SpotProps) {
  const editor = useSimple()
  const name = useBlockName()
  const { t } = useSpeech()
  const drag = createDrag()
  const isOpen = () => editor.chosen() === props.spot.id
  let button: HTMLButtonElement | undefined

  const close = () => {
    editor.choose(null)
    button?.focus()
  }

  // A block that changes its place takes the focus along.
  createEffect(
    () => props.spot.rect,
    () => {
      if (isOpen() && document.activeElement === document.body) button?.focus()
    },
  )

  return (
    <>
      <button
        type="button"
        ref={(element) => {
          button = element
        }}
        class={styles.spot}
        style={placeAt(props.spot.rect, props.scale)}
        aria-label={name(props.spot.block)}
        aria-description={props.spot.id}
        data-part={props.spot.id}
        aria-expanded={isOpen() ? "true" : "false"}
        draggable={drag.mayDrag(props.spot.block) ? "true" : "false"}
        onClick={() => editor.choose(isOpen() ? null : props.spot.id)}
        onKeyDown={(event) => {
          if (event.key === "Escape") close()
          const by = steps.get(event.key)

          if (by === undefined || !drag.mayDrag(props.spot.block)) return
          event.preventDefault()
          editor.step(props.spot.block, by)
        }}
        onDragStart={(event) => {
          event.dataTransfer?.setData("text/plain", props.spot.id)
          editor.drag(props.spot.block)
        }}
        onDragEnd={() => editor.drag(null)}
        onDragOver={(event) => drag.over(props.spot.block, event)}
        onDrop={(event) => drag.drop(props.spot.block, event)}
      />
      <Show when={isOpen()}>
        <div
          role="group"
          class={styles.panel}
          style={underBlock(props)}
          aria-label={name(props.spot.block)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return
            event.stopPropagation()
            close()
          }}
        >
          <p class={styles.panelTitle}>{name(props.spot.block)}</p>
          <BlockTools block={props.spot.block} />
          <div>
            <Button size="sm" variant="ghost" onClick={close}>
              {t("done")}
            </Button>
          </div>
        </div>
      </Show>
    </>
  )
}

/** What the page does not show now, ready to be put on it. A column is hidden by dragging it here. */
function Tray() {
  const editor = useSimple()
  const { t, say } = useSpeech()
  const hidden = () => editor.form().columns.flatMap(({ shown }, index) => (shown ? [] : [index]))

  const add = (block: Block, change: Parameters<typeof editor.change>[0]) => {
    editor.change(change)
    editor.chooseBlock(block)
  }

  return (
    <div
      role="group"
      class={styles.tray}
      aria-label={t("notOnPage")}
      onDragOver={(event) => {
        if (editor.dragged()?.kind === "columns") event.preventDefault()
      }}
      onDrop={(event) => {
        const held = editor.dragged()
        event.preventDefault()
        editor.drag(null)

        if (held?.kind === "columns") editor.showColumn(held.index, false)
      }}
    >
      <span class={styles.trayName}>{t("notOnPage")}</span>
      <For each={hidden()}>
        {(index) => (
          <Button
            size="sm"
            draggable="true"
            onDragStart={() => editor.drag({ kind: "columns", index })}
            onDragEnd={() => editor.drag(null)}
            onClick={() => editor.showColumn(index, true)}
          >
            + {t("columnNamed")} {say(editor.labelOf("columns", index))}
          </Button>
        )}
      </For>
      <Show when={editor.form().closing.length < simpleLimits.closing}>
        <Button
          size="sm"
          onClick={() =>
            add({ kind: "closing", index: editor.form().closing.length }, (form) => ({
              ...form,
              closing: [
                ...form.closing,
                {
                  kind: "signature",
                  role: { id: "Diterima oleh", en: "Received by" },
                  party: "receiver",
                  name: "",
                },
              ],
            }))
          }
        >
          + {t("closingColumn")}
        </Button>
      </Show>
      <Show when={editor.form().terms.id.trim() === ""}>
        <Button
          size="sm"
          onClick={() =>
            add({ kind: "terms" }, (form) => ({
              ...form,
              terms: { id: "Tulis syarat di sini.", en: "Write the terms here." },
            }))
          }
        >
          + {t("terms")}
        </Button>
      </Show>
    </div>
  )
}

export function SimpleSheet() {
  const editor = useSimple()
  const { t } = useSpeech()
  const desk = createWidth()
  const pages = () => editor.pages.preview()?.pages ?? []
  const widest = () => Math.max(1, ...pages().map((page) => page.width))
  const scale = () => Math.min(pixels * 1.15, Math.max(pixels / 4, desk.width() / widest()))

  return (
    <div class={styles.work}>
      <div
        class={styles.desk}
        ref={desk.ref}
        role="region"
        tabindex="0"
        aria-label={t("pages")}
        aria-describedby="simple-shortcuts"
      >
        <div id="simple-shortcuts">
          <VisuallyHidden>{t("simpleShortcuts")}</VisuallyHidden>
        </div>
        <DrawnPages pages={editor.pages}>
          <ol class={formDesigner.pageList}>
            <For each={pages()} keyed={false}>
              {(page, index) => (
                <li>
                  <div
                    class={formDesigner.sheet}
                    data-page={index + 1}
                    style={{
                      width: `${page().width * scale()}px`,
                      height: `${page().height * scale()}px`,
                    }}
                  >
                    <PageImage svg={page().svg} />
                    <For
                      each={editor.spots().filter((spot) => spot.page === index + 1)}
                      keyed={(spot) => spot.id}
                    >
                      {(spot) => <BlockSpot spot={spot()} page={page()} scale={scale()} />}
                    </For>
                  </div>
                  <p class={formDesigner.pageLabel}>
                    {t("page")} {index + 1}
                  </p>
                </li>
              )}
            </For>
          </ol>
        </DrawnPages>
      </div>
      <Show when={editor.mayDesign && !editor.asPrinted()}>
        <Tray />
      </Show>
    </div>
  )
}
