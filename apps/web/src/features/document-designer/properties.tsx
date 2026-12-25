import type { JSX } from "@solidjs/web"
import { For, Match, Show, Switch } from "solid-js"
import {
  type FormTemplate,
  type GroupNode,
  type MasterPage,
  masterPages,
  paperSizes,
  type PaperName,
  type Placement,
  type Section,
  symbologies,
  type TemplateNode,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { DockTabs } from "../../ui/primitives/dock-tabs.tsx"
import { BoxEditor, ConditionEditor, StrokeEditor } from "./box-properties.tsx"
import { fieldOptions, formatKey, formatOf, optionsFrom } from "./choices.ts"
import {
  CheckField,
  ChoiceField,
  ColorField,
  EditableList,
  FieldLayout,
  LocalizedField,
  NumberField,
  Pair,
  PropertyGroup,
  TextField,
} from "./controls.tsx"
import { ImageProperties } from "./image-properties.tsx"
import { useSpeech } from "./language.ts"
import {
  isList,
  isPlaced,
  placedAt,
  type NodeKind,
  type NodeOf,
  type NodePart,
  put,
  replaceMaster,
  replaceNode,
  replaceSection,
} from "./model.ts"
import { useDesigner } from "./state.ts"
import { TableEditor, WidthEditor } from "./table-properties.tsx"
import {
  BoundField,
  LetterFields,
  ParagraphFields,
  RunsEditor,
  TextStyleEditor,
  useStyleOptions,
} from "./text-properties.tsx"
import { masterWords } from "./words.ts"

const sides = ["top", "right", "bottom", "left"] as const

/** An optional switch of a template is there only when it is on. */
const on = (checked: boolean) => (checked ? true : undefined)

// The form ----------------------------------------------------------------------------------------

function NamedStyles(props: {
  readonly template: FormTemplate
  readonly onChange: (template: FormTemplate, tag?: string) => void
}) {
  const { t } = useSpeech()

  const add = () => {
    const taken = new Set(props.template.styles.map((style) => style.id))
    let count = 1

    while (taken.has(`style-${count}`)) count += 1

    props.onChange({
      ...props.template,
      styles: [
        ...props.template.styles,
        { id: `style-${count}`, name: `${t("style")} ${count}`, text: { size: 10 } },
      ],
    })
  }

  return (
    <PropertyGroup title={t("styles")}>
      <EditableList
        name={t("style")}
        items={props.template.styles}
        onChange={(next, tag) => props.onChange({ ...props.template, styles: next }, tag)}
      >
        {(style, change) => (
          <details class={styles.fold}>
            <summary class={styles.itemTitle}>{style().name}</summary>
            <TextField
              label={t("name")}
              maxLength={60}
              value={style().name}
              onChange={(name) => {
                if (name.trim() !== "") change({ ...style(), name }, "style-name")
              }}
            />
            <TextStyleEditor
              value={style().text}
              onChange={(text, tag) => change({ ...style(), text: text ?? {} }, tag)}
            />
          </details>
        )}
      </EditableList>
      <Show when={props.template.styles.length < 40}>
        <Button size="compact" onClick={add}>
          {t("addStyle")}
        </Button>
      </Show>
    </PropertyGroup>
  )
}

function FormProperties() {
  const designer = useDesigner()
  const { t } = useSpeech()

  const set = (template: FormTemplate, tag?: string) => designer.change(() => template, tag)

  return (
    <>
      <PropertyGroup title={t("form")}>
        <ChoiceField
          label={t("language")}
          value={designer.template().language}
          options={[
            { value: "id", label: t("languageId") },
            { value: "en", label: t("languageEn") },
            {
              value: "party",
              label: t("languageParty"),
              disabled: designer.contract.language === undefined,
            },
          ]}
          onChange={(language) => set({ ...designer.template(), language })}
        />
      </PropertyGroup>
      <NamedStyles template={designer.template()} onChange={set} />
    </>
  )
}

// Sections and master pages -----------------------------------------------------------------------

const papers: ReadonlyArray<{ readonly value: PaperName; readonly label: string }> = [
  { value: "A3", label: "A3" },
  { value: "A4", label: "A4" },
  { value: "A5", label: "A5" },
  { value: "Letter", label: "Letter" },
  { value: "Legal", label: "Legal" },
  { value: "Continuous", label: "Continuous form 9,5 × 11 in" },
  { value: "Roll80", label: "Roll 80 mm" },
  { value: "Roll58", label: "Roll 58 mm" },
]

function PaperEditor(props: {
  readonly paper: Section["paper"]
  readonly onChange: (paper: Section["paper"]) => void
}) {
  const { t } = useSpeech()

  return (
    <PropertyGroup title={t("paper")}>
      <ChoiceField
        label={t("size")}
        value={props.paper.size}
        options={papers}
        onChange={(size) => props.onChange({ ...props.paper, size })}
      />
      <Show when={paperSizes[props.paper.size][1] !== null}>
        <CheckField
          label={t("landscape")}
          checked={props.paper.landscape === true}
          onChange={(checked) => props.onChange(put(props.paper, "landscape", on(checked)))}
        />
      </Show>
      <p class={styles.note}>{t("margins")}</p>
      <Pair>
        <For each={sides}>
          {(side) => (
            <NumberField
              label={t(side)}
              min={0}
              max={120}
              value={props.paper.margin[side]}
              onChange={(value) =>
                props.onChange({
                  ...props.paper,
                  margin: { ...props.paper.margin, [side]: value ?? 0 },
                })
              }
            />
          )}
        </For>
      </Pair>
      <NumberField
        label={t("firstTop")}
        min={0}
        max={200}
        value={props.paper.firstTop ?? 0}
        onChange={(value) =>
          props.onChange(put(props.paper, "firstTop", value === 0 ? undefined : value))
        }
      />
    </PropertyGroup>
  )
}

const useSetSection = () => {
  const designer = useDesigner()

  return (section: Section, tag?: string) =>
    designer.change(
      (template) => replaceSection(template, section),
      tag === undefined ? undefined : `${section.id}:${tag}`,
    )
}

function SectionProperties(props: { readonly section: Section }) {
  const { t } = useSpeech()
  const set = useSetSection()

  return (
    <PropertyGroup title={t("sectionName")}>
      <TextField
        label={t("name")}
        maxLength={60}
        value={props.section.name}
        onChange={(name) => {
          if (name.trim() !== "") set({ ...props.section, name }, "name")
        }}
      />
      <NumberField
        label={t("gap")}
        min={0}
        max={100}
        value={props.section.gap ?? 0}
        onChange={(gap) => set(put(props.section, "gap", gap === 0 ? undefined : gap))}
      />
    </PropertyGroup>
  )
}

function MasterProperties(props: { readonly master: MasterPage }) {
  const designer = useDesigner()
  const { t, say } = useSpeech()

  const set = (master: MasterPage, tag?: string) =>
    designer.change(
      (template) => replaceMaster(template, master),
      tag === undefined ? undefined : `${master.id}:${tag}`,
    )

  return (
    <PropertyGroup title={t("masterName")}>
      <TextField
        label={t("name")}
        maxLength={60}
        value={props.master.name}
        onChange={(name) => {
          if (name.trim() !== "") set({ ...props.master, name }, "name")
        }}
      />
      <ChoiceField
        label={t("shownOn")}
        value={props.master.on}
        options={masterPages.map((value) => ({ value, label: say(masterWords[value]) }))}
        onChange={(shown) => set({ ...props.master, on: shown })}
      />
    </PropertyGroup>
  )
}

// Nodes -------------------------------------------------------------------------------------------

interface NodeEditorProps<Node extends TemplateNode = TemplateNode> {
  readonly node: Node
  readonly onChange: (node: Node, tag?: string) => void
}

function PlacementEditor(props: {
  readonly at: Placement
  readonly onChange: (at: Placement) => void
}) {
  const { t, say } = useSpeech()

  return (
    <>
      <Pair>
        <NumberField
          label={t("x")}
          min={-420}
          max={420}
          value={props.at.x}
          onChange={(x) => props.onChange({ ...props.at, x: x ?? 0 })}
        />
        <NumberField
          label={t("y")}
          min={-420}
          max={420}
          value={props.at.y}
          onChange={(y) => props.onChange({ ...props.at, y: y ?? 0 })}
        />
        <NumberField
          label={t("width")}
          min={0.1}
          max={420}
          value={props.at.width}
          onChange={(width) => props.onChange({ ...props.at, width: width ?? 10 })}
        />
        <NumberField
          label={t("height")}
          optional
          placeholder={t("grows")}
          min={0}
          max={420}
          value={props.at.height}
          onChange={(height) => props.onChange(put(props.at, "height", height))}
        />
      </Pair>
      <Pair>
        <NumberField
          label={t("rotate")}
          min={-360}
          max={360}
          value={props.at.rotate ?? 0}
          onChange={(rotate) =>
            props.onChange(put(props.at, "rotate", rotate === 0 ? undefined : rotate))
          }
        />
        <ChoiceField
          label={t("vertical")}
          value={props.at.vertical ?? "top"}
          options={[
            { value: "top", label: t("top") },
            { value: "middle", label: say({ id: "Tengah", en: "Middle" }) },
            { value: "bottom", label: t("bottom") },
          ]}
          onChange={(vertical) =>
            props.onChange(put(props.at, "vertical", vertical === "top" ? undefined : vertical))
          }
        />
      </Pair>
    </>
  )
}

function FlowEditor(props: NodeEditorProps & { readonly isBlock: boolean }) {
  const { t } = useSpeech()

  return (
    <>
      <Pair>
        <NumberField
          label={t("above")}
          min={0}
          max={200}
          value={props.node.above ?? 0}
          onChange={(value) =>
            props.onChange(put(props.node, "above", value === 0 ? undefined : value))
          }
        />
        <NumberField
          label={t("below")}
          min={0}
          max={200}
          value={props.node.below ?? 0}
          onChange={(value) =>
            props.onChange(put(props.node, "below", value === 0 ? undefined : value))
          }
        />
      </Pair>
      <CheckField
        label={t("keep")}
        checked={props.node.keep === true}
        onChange={(checked) => props.onChange(put(props.node, "keep", on(checked)))}
      />
      <CheckField
        label={t("keepWithNext")}
        checked={props.node.keepWithNext === true}
        onChange={(checked) => props.onChange(put(props.node, "keepWithNext", on(checked)))}
      />
      <Show when={props.isBlock}>
        <CheckField
          label={t("breakBefore")}
          checked={props.node.breakBefore === true}
          onChange={(checked) => props.onChange(put(props.node, "breakBefore", on(checked)))}
        />
      </Show>
    </>
  )
}

function PlaceGroup(props: NodeEditorProps & { readonly part: NodePart }) {
  const { t } = useSpeech()

  return (
    <PropertyGroup title={t("place")}>
      <Show when={isPlaced(props.part.within) && props.node.at}>
        {(at) => (
          <PlacementEditor
            at={at()}
            onChange={(next) => props.onChange(placedAt(props.node, next))}
          />
        )}
      </Show>
      <Show when={props.part.within === "row"}>
        <WidthEditor
          width={props.node.width}
          onChange={(width) => props.onChange({ ...props.node, width })}
        />
      </Show>
      <Show when={!isPlaced(props.part.within)}>
        <FlowEditor
          node={props.node}
          isBlock={props.part.within === "section" || props.part.within === "flow"}
          onChange={props.onChange}
        />
      </Show>
    </PropertyGroup>
  )
}

function FieldProperties(props: NodeEditorProps<NodeOf<"field">>) {
  const designer = useDesigner()
  const { t } = useSpeech()

  return (
    <PropertyGroup title={t("content")}>
      <BoundField
        field={props.node.field}
        format={formatKey(props.node.format)}
        choices={designer.choices(props.node.id)}
        onField={(field) => props.onChange(put({ ...props.node, field }, "format", undefined))}
        onFormat={(format) => props.onChange(put(props.node, "format", formatOf(format)))}
      />
      <LocalizedField
        label={t("label")}
        value={props.node.label}
        onChange={(label) => props.onChange({ ...props.node, label }, "label")}
      />
      <Pair>
        <ChoiceField
          label={t("labelAt")}
          value={props.node.labelAt}
          options={[
            { value: "start", label: t("labelStart") },
            { value: "top", label: t("labelTop") },
            { value: "none", label: t("labelNone") },
          ]}
          onChange={(labelAt) => props.onChange({ ...props.node, labelAt })}
        />
        <NumberField
          label={t("labelWidth")}
          min={5}
          max={200}
          value={props.node.labelWidth ?? 30}
          onChange={(labelWidth) => props.onChange(put(props.node, "labelWidth", labelWidth))}
        />
      </Pair>
      <PropertyGroup closed title={t("labelText")}>
        <TextStyleEditor
          value={props.node.labelText}
          onChange={(text, tag) => props.onChange(put(props.node, "labelText", text), tag)}
        />
      </PropertyGroup>
    </PropertyGroup>
  )
}

const codeNames = {
  qr: "QR",
  datamatrix: "Data Matrix",
  code128: "Code 128",
  code39: "Code 39",
  ean13: "EAN-13",
  ean8: "EAN-8",
  itf: "ITF",
} as const

function BarcodeProperties(props: NodeEditorProps<NodeOf<"barcode">>) {
  const designer = useDesigner()
  const { t } = useSpeech()

  return (
    <PropertyGroup title={t("content")}>
      <ChoiceField
        label={t("symbology")}
        value={props.node.symbology}
        options={symbologies.map((value) => ({ value, label: codeNames[value] }))}
        onChange={(symbology) => props.onChange({ ...props.node, symbology })}
      />
      <BoundField
        field={props.node.field}
        choices={designer.choices(props.node.id)}
        onField={(field) => props.onChange({ ...props.node, field })}
      />
      <Pair>
        <NumberField
          label={t("width")}
          min={5}
          max={420}
          value={props.node.wide}
          onChange={(wide) => props.onChange({ ...props.node, wide: wide ?? 25 })}
        />
        <NumberField
          label={t("height")}
          min={5}
          max={420}
          value={props.node.high}
          onChange={(high) => props.onChange({ ...props.node, high: high ?? 25 })}
        />
      </Pair>
      <CheckField
        label={t("caption")}
        checked={props.node.caption === true}
        onChange={(checked) => props.onChange(put(props.node, "caption", on(checked)))}
      />
    </PropertyGroup>
  )
}

function SignatureProperties(props: NodeEditorProps<NodeOf<"signature">>) {
  const designer = useDesigner()
  const { t } = useSpeech()
  const choices = () => designer.choices(props.node.id)

  return (
    <>
      <PropertyGroup title={t("role")}>
        <RunsEditor
          runs={props.node.role}
          choices={choices()}
          onChange={(role, tag) => props.onChange({ ...props.node, role }, tag)}
        />
      </PropertyGroup>
      <PropertyGroup title={t("signer")}>
        <RunsEditor
          runs={props.node.signer}
          choices={choices()}
          onChange={(signer, tag) => props.onChange({ ...props.node, signer }, tag)}
        />
        <NumberField
          label={t("signSpace")}
          min={0}
          max={100}
          value={props.node.space}
          onChange={(space) => props.onChange({ ...props.node, space: space ?? 0 })}
        />
      </PropertyGroup>
    </>
  )
}

const defaultStroke = { width: 0.75, color: "#1d1d1b", dash: "solid" } as const

function EllipseProperties(props: NodeEditorProps<NodeOf<"ellipse">>) {
  const { t } = useSpeech()

  return (
    <PropertyGroup title={t("line")}>
      <StrokeEditor
        stroke={props.node.stroke ?? defaultStroke}
        onChange={(stroke, tag) => props.onChange({ ...props.node, stroke }, tag)}
      />
      <ColorField
        label={t("fill")}
        none={t("none")}
        value={props.node.fill}
        onChange={(fill) => props.onChange(put(props.node, "fill", fill), "fill")}
      />
    </PropertyGroup>
  )
}

function LineProperties(props: NodeEditorProps<NodeOf<"line">>) {
  const { t } = useSpeech()

  return (
    <PropertyGroup title={t("line")}>
      <StrokeEditor
        stroke={props.node.stroke}
        onChange={(stroke, tag) => props.onChange({ ...props.node, stroke }, tag)}
      />
      <Show when={props.node.at}>
        <CheckField
          label={t("verticalLine")}
          checked={props.node.vertical === true}
          onChange={(checked) => props.onChange(put(props.node, "vertical", on(checked)))}
        />
      </Show>
    </PropertyGroup>
  )
}

const layoutWords = {
  flow: { id: "Mengalir ke bawah", en: "Flows down" },
  row: { id: "Sebaris", en: "In a row" },
  columns: { id: "Berkolom", en: "In columns" },
  positioned: { id: "Berposisi", en: "Positioned" },
} as const

/** The height of a frame that flows. One at a fixed place has it with its place. */
function FrameHeight(props: NodeEditorProps<GroupNode>) {
  const { t } = useSpeech()

  return (
    <Show when={props.node.at?.height === undefined}>
      <NumberField
        label={t("height")}
        min={1}
        max={420}
        value={props.node.high ?? 0}
        onChange={(high) => props.onChange({ ...props.node, high: high ?? 20 })}
      />
    </Show>
  )
}

/** The space between children that follow each other, and the columns they fill. */
function FlowMeasures(props: NodeEditorProps<GroupNode>) {
  const { t } = useSpeech()

  return (
    <>
      <NumberField
        label={t("gap")}
        min={0}
        max={100}
        value={props.node.gap ?? 0}
        onChange={(gap) => props.onChange(put(props.node, "gap", gap === 0 ? undefined : gap))}
      />
      <Show when={props.node.layout === "columns"}>
        <NumberField
          label={t("columnCount")}
          min={2}
          max={4}
          value={props.node.columns ?? 2}
          onChange={(columns) =>
            props.onChange({ ...props.node, columns: Math.round(columns ?? 2) })
          }
        />
      </Show>
    </>
  )
}

function GroupProperties(props: NodeEditorProps<GroupNode>) {
  const designer = useDesigner()
  const { t, say } = useSpeech()
  const lists = () => designer.choices(props.node.id).filter(isList)

  return (
    <PropertyGroup title={t("groupTitle")}>
      <ChoiceField
        label={t("groupLayout")}
        value={props.node.layout}
        options={optionsFrom(layoutWords, say)}
        onChange={(layout) => designer.arrange(props.node.id, layout)}
      />
      <Show when={props.node.layout === "positioned"} fallback={<FlowMeasures {...props} />}>
        <FrameHeight {...props} />
      </Show>
      <ChoiceField
        label={t("repeat")}
        value={props.node.repeat ?? ""}
        options={[
          { value: "", label: t("once") },
          ...fieldOptions(lists(), props.node.repeat ?? "", say),
        ]}
        onChange={(list) =>
          props.onChange(put(props.node, "repeat", list === "" ? undefined : list))
        }
      />
      <Button size="compact" onClick={() => designer.ungroup(props.node.id)}>
        {t("ungroup")}
      </Button>
    </PropertyGroup>
  )
}

const ofKind = <Kind extends NodeKind>(node: TemplateNode, kind: Kind) =>
  // SAFETY: the kind tells which member of the union the node is.
  node.kind === kind ? (node as NodeOf<Kind>) : undefined

function ContentGroup(props: NodeEditorProps) {
  const designer = useDesigner()
  const { t } = useSpeech()

  return (
    <Switch>
      <Match when={ofKind(props.node, "text")}>
        {(node) => (
          <PropertyGroup title={t("content")}>
            <RunsEditor
              runs={node().runs}
              choices={designer.choices(node().id)}
              onChange={(runs, tag) => props.onChange({ ...node(), runs }, tag)}
            />
          </PropertyGroup>
        )}
      </Match>
      <Match when={ofKind(props.node, "field")}>
        {(node) => <FieldProperties node={node()} onChange={props.onChange} />}
      </Match>
      <Match when={ofKind(props.node, "image")}>
        {(node) => <ImageProperties node={node()} onChange={props.onChange} />}
      </Match>
      <Match when={ofKind(props.node, "barcode")}>
        {(node) => <BarcodeProperties node={node()} onChange={props.onChange} />}
      </Match>
      <Match when={ofKind(props.node, "line")}>
        {(node) => <LineProperties node={node()} onChange={props.onChange} />}
      </Match>
      <Match when={ofKind(props.node, "ellipse")}>
        {(node) => <EllipseProperties node={node()} onChange={props.onChange} />}
      </Match>
      <Match when={ofKind(props.node, "space")}>
        {(node) => (
          <PropertyGroup title={t("content")}>
            <NumberField
              label={t("height")}
              min={0}
              max={420}
              value={node().high}
              onChange={(high) => props.onChange({ ...node(), high: high ?? 5 })}
            />
          </PropertyGroup>
        )}
      </Match>
      <Match when={ofKind(props.node, "signature")}>
        {(node) => <SignatureProperties node={node()} onChange={props.onChange} />}
      </Match>
      <Match when={ofKind(props.node, "table")}>
        {(node) => <TableEditor table={node()} onChange={props.onChange} />}
      </Match>
      <Match when={ofKind(props.node, "group")}>
        {(node) => <GroupProperties node={node()} onChange={props.onChange} />}
      </Match>
    </Switch>
  )
}

const useSetNode = () => {
  const designer = useDesigner()

  return (node: TemplateNode, tag?: string) =>
    designer.change(
      (template) => replaceNode(template, node),
      tag === undefined ? undefined : `${node.id}:${tag}`,
    )
}

function NodeProperties(props: { readonly node: TemplateNode }) {
  const { t } = useSpeech()
  const set = useSetNode()

  return (
    <>
      <PropertyGroup title={t("identity")}>
        <TextField
          label={t("name")}
          maxLength={60}
          value={props.node.name}
          placeholder={props.node.id}
          onChange={(name) =>
            set(put(props.node, "name", name.trim() === "" ? undefined : name), "name")
          }
        />
        <CheckField
          label={t("hide")}
          checked={props.node.hidden === true}
          onChange={(checked) => set(put(props.node, "hidden", on(checked)))}
        />
      </PropertyGroup>
      <ContentGroup node={props.node} onChange={set} />
    </>
  )
}

function Nothing(props: { readonly word: "nothingHere" | "severalNote" }) {
  const { t } = useSpeech()

  return <p class={styles.note}>{t(props.word)}</p>
}

/** What is chosen, told apart by kind so that each tab can say what it has for it. */
const useChosen = () => {
  const designer = useDesigner()

  return {
    several: () => designer.selection().length > 1,
    section: () => {
      const part = designer.selected()

      return part?.kind === "section" ? part.value : undefined
    },
    master: () => {
      const part = designer.selected()

      return part?.kind === "master" ? part.value : undefined
    },
    node: () => {
      const part = designer.selected()

      return part?.kind === "node" ? part : undefined
    },
  }
}

function ContentTab() {
  const { several, section, master, node } = useChosen()

  return (
    <Switch fallback={<FormProperties />}>
      <Match when={several()}>
        <Nothing word="severalNote" />
      </Match>
      <Match when={section()}>{(value) => <SectionProperties section={value()} />}</Match>
      <Match when={master()}>{(value) => <MasterProperties master={value()} />}</Match>
      <Match when={node()}>{(part) => <NodeProperties node={part().value} />}</Match>
    </Switch>
  )
}

function PlaceTab() {
  const { section, node } = useChosen()
  const setSection = useSetSection()
  const set = useSetNode()
  const placed = () => (node()?.value.kind === "page_break" ? undefined : node())

  return (
    <Switch fallback={<Nothing word="nothingHere" />}>
      <Match when={section()}>
        {(value) => (
          <PaperEditor
            paper={value().paper}
            onChange={(paper) => setSection({ ...value(), paper })}
          />
        )}
      </Match>
      <Match when={placed()}>
        {(part) => <PlaceGroup part={part()} node={part().value} onChange={set} />}
      </Match>
    </Switch>
  )
}

const boxless = new Set<NodeKind>(["page_break", "space"])

function BoxTab() {
  const { node } = useChosen()
  const set = useSetNode()

  const boxed = () => {
    const value = node()?.value

    return value === undefined || boxless.has(value.kind) ? undefined : value
  }

  return (
    <Show when={boxed()} fallback={<Nothing word="nothingHere" />}>
      {(value) => (
        <BoxEditor box={value().box} onChange={(box, tag) => set(put(value(), "box", box), tag)} />
      )}
    </Show>
  )
}

function ConditionTab() {
  const designer = useDesigner()
  const { section, node } = useChosen()
  const setSection = useSetSection()
  const set = useSetNode()

  return (
    <Switch fallback={<Nothing word="nothingHere" />}>
      <Match when={section()}>
        {(value) => (
          <ConditionEditor
            condition={value().when}
            choices={designer.choices(null)}
            onChange={(when, tag) => setSection(put(value(), "when", when), tag)}
          />
        )}
      </Match>
      <Match when={node()}>
        {(part) => (
          <ConditionEditor
            condition={part().value.when}
            choices={designer.choices(part().id)}
            onChange={(when, tag) => set(put(part().value, "when", when), tag)}
          />
        )}
      </Match>
    </Switch>
  )
}

/** Fields of one tab. Someone who may only look sees them, and cannot change them. */
function Fields(props: { readonly children: JSX.Element }) {
  const designer = useDesigner()

  return (
    <fieldset class={styles.fields} disabled={!designer.mayDesign}>
      <FieldLayout value="row">{props.children}</FieldLayout>
    </fieldset>
  )
}

/** The letters of the chosen parts, or those every part of the form starts from. */
function LetterTab(props: { readonly paragraph?: boolean }) {
  const designer = useDesigner()
  const { t } = useSpeech()
  const styleOptions = useStyleOptions()
  const nothing = () => designer.selection().length === 0
  const first = () => designer.lettered()[0]?.value
  const value = () => (nothing() ? designer.template().text : first()?.text)

  return (
    <Show when={nothing() || first()} fallback={<p class={styles.note}>{t("noLetters")}</p>}>
      <Show when={!nothing()} fallback={<p class={styles.note}>{t("formLetters")}</p>}>
        <ChoiceField
          label={t("style")}
          value={first()?.style ?? ""}
          options={styleOptions()}
          onChange={(style) => designer.follow(style === "" ? undefined : style)}
        />
      </Show>
      <Show
        when={props.paragraph}
        fallback={<LetterFields value={value()} set={designer.restyle} />}
      >
        <ParagraphFields value={value()} set={designer.restyle} />
      </Show>
    </Show>
  )
}

export function PropertiesDock() {
  const { t } = useSpeech()

  return (
    <>
      <h2 id="designer-properties" class={styles.dockTitle}>
        {t("properties")}
      </h2>
      <DockTabs
        label={t("letters")}
        items={[
          {
            value: "letters",
            label: t("letters"),
            content: () => (
              <Fields>
                <LetterTab />
              </Fields>
            ),
          },
          {
            value: "paragraph",
            label: t("paragraph"),
            content: () => (
              <Fields>
                <LetterTab paragraph />
              </Fields>
            ),
          },
        ]}
      />
      <DockTabs
        label={t("properties")}
        items={[
          {
            value: "content",
            label: t("partContent"),
            content: () => (
              <Fields>
                <ContentTab />
              </Fields>
            ),
          },
          {
            value: "place",
            label: t("partPlace"),
            content: () => (
              <Fields>
                <PlaceTab />
              </Fields>
            ),
          },
          {
            value: "box",
            label: t("partBox"),
            content: () => (
              <Fields>
                <BoxTab />
              </Fields>
            ),
          },
          {
            value: "condition",
            label: t("partCondition"),
            content: () => (
              <Fields>
                <ConditionTab />
              </Fields>
            ),
          },
        ]}
      />
    </>
  )
}
