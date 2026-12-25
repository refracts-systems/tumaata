import type { JSX } from "@solidjs/web"
import { createUniqueId, For, Show } from "solid-js"
import type { Placement } from "../../../../../framework/foundation/document-template/mod.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Input } from "../../ui/primitives/input.tsx"
import { Select } from "../../ui/primitives/select.tsx"
import { type Tool, ToolBar } from "../../ui/primitives/tool-bar.tsx"
import type { Command, Commands } from "./commands.ts"
import { useSpeech } from "./language.ts"
import { isUnderlined, lettersOf } from "./letters.ts"
import { placedAt, put, type Rect, replaceNode } from "./model.ts"
import { useDesigner } from "./state.ts"
import { fonts } from "./text-properties.tsx"
import { zooms } from "./view.ts"

/** The rows of tools under the menus: the commands used most, the letters, and the arrangement. */

const toolOf = ({ icon, ...command }: Command): ReadonlyArray<Tool> =>
  icon === undefined ? [] : [{ ...command, icon }]

const Line = () => <span class={styles.barLine} aria-hidden="true" />

function CommonTools(props: { readonly commands: Commands }) {
  const { view } = useDesigner()
  const { t } = useSpeech()
  const { edit, view: looks } = props.commands

  const groups = () => [
    [edit.undo(), edit.redo()].flatMap(toolOf),
    [edit.cut(), edit.copy(), edit.paste(), edit.duplicate(), edit.remove()].flatMap(toolOf),
    [looks.rulers(), looks.grid(), looks.snaps(), looks.edges(), looks.names()].flatMap(toolOf),
    [looks.zoomOut(), looks.zoomIn()].flatMap(toolOf),
  ]

  return (
    <>
      <ToolBar label={t("commonTools")} groups={groups()} />
      <div class={styles.zoom}>
        <Select
          compact
          aria-label={t("zoom")}
          value={view.zoom()}
          options={zooms.map((value) => ({
            value,
            label: value === "fit" ? t("fitWidth") : `${Number(value) * 100}%`,
          }))}
          onChange={(event) => {
            const zoom = zooms.find((one) => one === event.currentTarget.value)

            if (zoom !== undefined) view.setZoom(zoom)
          }}
        />
      </div>
    </>
  )
}

const textSides = [
  { align: "start", word: "alignStart", icon: "editor.text-start" },
  { align: "center", word: "alignCenter", icon: "editor.text-center" },
  { align: "end", word: "alignEnd", icon: "editor.text-end" },
  { align: "justify", word: "alignBoth", icon: "editor.text-justify" },
] as const

const looks = [
  { look: "bold", icon: "editor.bold" },
  { look: "italic", icon: "editor.italic" },
] as const

/** The letters of the chosen parts, or of the whole form when nothing is chosen. */
function LetterTools() {
  const designer = useDesigner()
  const { t } = useSpeech()
  const nothing = () => designer.selection().length === 0
  const first = () => designer.lettered()[0]?.value
  const now = () => lettersOf(designer.template(), first())
  const off = () => !designer.mayDesign || (!nothing() && first() === undefined)
  const wordless = () => !designer.lettered().some((part) => part.value.kind === "text")

  const tools = (): ReadonlyArray<ReadonlyArray<Tool>> => [
    [
      ...looks.map(({ look, icon }) => ({
        label: t(look),
        icon,
        pressed: now()[look],
        disabled: off(),
        run: () => designer.restyle(look, !now()[look]),
      })),
      {
        label: t("underline"),
        icon: "editor.underline",
        pressed: isUnderlined(first()),
        disabled: off() || wordless(),
        run: () => designer.underline(!isUnderlined(first())),
      },
    ],
    textSides.map(({ align, word, icon }) => ({
      label: t(word),
      icon,
      pressed: now().align === align,
      disabled: off(),
      run: () => designer.restyle("align", align),
    })),
  ]

  const resize = (text: string) => {
    const size = Number(text.trim().replace(",", "."))

    if (Number.isFinite(size) && size > 0) {
      designer.restyle("size", Math.min(96, Math.max(4, Math.round(size * 100) / 100)))
    }
  }

  return (
    <>
      <div class={styles.fontName}>
        <Select
          compact
          aria-label={t("letterFont")}
          disabled={off()}
          value={now().font}
          options={fonts}
          onChange={(event) => {
            const font = fonts.find(({ value }) => value === event.currentTarget.value)

            if (font !== undefined) designer.restyle("font", font.value)
          }}
        />
      </div>
      <div class={styles.fontSize}>
        <Input
          compact
          aria-label={t("letterSize")}
          inputmode="decimal"
          disabled={off()}
          value={String(now().size)}
          onChange={(event) => {
            resize(event.currentTarget.value)
            event.currentTarget.value = String(now().size)
          }}
        />
      </div>
      <ToolBar label={t("letterTools")} groups={tools()} />
      <input
        type="color"
        class={styles.toolSwatch}
        aria-label={t("colorPick")}
        title={t("colorPick")}
        disabled={off()}
        value={now().color}
        onInput={(event) => designer.restyle("color", event.currentTarget.value, "text-color")}
      />
    </>
  )
}

const measures = [
  { key: "x", short: "X", least: -420 },
  { key: "y", short: "Y", least: -420 },
  { key: "width", short: "L", least: 0.1 },
  { key: "height", short: "T", least: 0 },
] as const

type Measure = (typeof measures)[number]["key"]

const rounded = (value: number) => Math.round(value * 10) / 10

/** The place and size of one part in millimetres. One that flows shows where it landed. */
function MeasureTools() {
  const designer = useDesigner()
  const { t } = useSpeech()

  const part = () => designer.selected()

  const placed = () => {
    const now = part()

    return now?.kind === "node" && now.value.at !== undefined ? now.value : undefined
  }

  const landed = (): Partial<Rect> => designer.rects().get(part()?.id ?? "") ?? {}

  const shown = (key: Measure) => {
    const value = { ...landed(), ...placed()?.at }[key]

    return value === undefined ? "" : String(rounded(value))
  }

  const set = (key: Measure, least: number, text: string) => {
    const node = placed()
    const value = Number.parseFloat(text.replace(",", "."))

    if (node?.at === undefined || Number.isNaN(value)) return
    const at: Placement = put(node.at, key, rounded(Math.min(420, Math.max(least, value))))
    designer.change((template) => replaceNode(template, placedAt(node, at)))
  }

  return (
    <div class={styles.measure} role="group" aria-label={t("measures")}>
      <For each={measures}>
        {({ key, short, least }) => {
          const id = createUniqueId()

          return (
            <>
              <label for={id} title={t(key)}>
                {short}
              </label>
              <div class={styles.measureInput}>
                <Input
                  compact
                  id={id}
                  aria-label={t(key)}
                  inputmode="decimal"
                  disabled={!designer.mayDesign || placed() === undefined}
                  value={shown(key)}
                  onChange={(event) => {
                    set(key, least, event.currentTarget.value)
                    event.currentTarget.value = shown(key)
                  }}
                />
              </div>
            </>
          )
        }}
      </For>
      <span class={styles.barNote}>mm</span>
    </div>
  )
}

function ArrangeTools(props: { readonly commands: Commands }) {
  const { t } = useSpeech()
  const { arrange } = props.commands

  const groups = () => {
    const align = arrange.align()
    const [front, , , back] = arrange.layers()

    return [
      align.slice(0, 6).flatMap(toolOf),
      [...align.slice(6), ...arrange.alike()].flatMap(toolOf),
      [front!, back!].flatMap(toolOf),
      [arrange.group(), arrange.ungroup()].flatMap(toolOf),
    ]
  }

  return <ToolBar label={t("arrangeTools")} groups={groups()} />
}

function SamplePicker() {
  const designer = useDesigner()
  const { t, say } = useSpeech()

  return (
    <div class={styles.sample}>
      <Select
        compact
        aria-label={t("sample")}
        value={designer.pages.sample()}
        options={designer.contract.samples.map(({ name, label }) => ({
          value: name,
          label: say(label),
        }))}
        onChange={(event) => designer.pages.setSample(event.currentTarget.value)}
      />
    </div>
  )
}

/** A row that scrolls by itself on a narrow screen, so the page never does. */
function Row(props: { readonly label: string; readonly children: JSX.Element }) {
  return (
    <div class={styles.bar} role="group" aria-label={props.label}>
      {props.children}
    </div>
  )
}

export function ToolRows(props: { readonly commands: Commands }) {
  const designer = useDesigner()
  const { t } = useSpeech()

  return (
    <>
      <Row label={t("letterRow")}>
        <CommonTools commands={props.commands} />
        <Line />
        <LetterTools />
      </Row>
      <Row label={t("arrangeRow")}>
        <Show when={designer.mayDesign}>
          <ArrangeTools commands={props.commands} />
          <Line />
        </Show>
        <MeasureTools />
        <span class={styles.barSpace} />
        <span class={styles.barNote} aria-hidden="true">
          {t("sample")}
        </span>
        <SamplePicker />
      </Row>
    </>
  )
}
