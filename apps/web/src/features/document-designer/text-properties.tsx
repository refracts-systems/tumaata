import { Show } from "solid-js"
import type {
  Run,
  TextStyleChange,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { fieldOptions, formatKey, formatOf, formatOptions, type Option } from "./choices.ts"
import {
  CheckField,
  ChoiceField,
  ColorField,
  EditableList,
  LocalizedField,
  NumberField,
  Pair,
} from "./controls.tsx"
import { useSpeech } from "./language.ts"
import { withLetter } from "./letters.ts"
import { type FieldChoice, isValue, put } from "./model.ts"
import { useDesigner } from "./state.ts"

/** Which field a part prints, and how it is written. */
export function BoundField(props: {
  readonly field: string
  readonly format?: string
  readonly choices: ReadonlyArray<FieldChoice>
  readonly onField: (field: string) => void
  readonly onFormat?: (format: string) => void
}) {
  const { t, say } = useSpeech()
  const chosen = () => props.choices.find((choice) => choice.path === props.field)?.field

  return (
    <>
      <ChoiceField
        label={t("field")}
        value={props.field}
        options={fieldOptions(props.choices.filter(isValue), props.field, say)}
        onChange={props.onField}
      />
      <Show when={props.onFormat}>
        {(change) => (
          <ChoiceField
            label={t("format")}
            value={props.format ?? ""}
            options={formatOptions(chosen(), say)}
            onChange={(format) => change()(format)}
          />
        )}
      </Show>
    </>
  )
}

type FieldRun = Extract<Run, { readonly field: string }>

type TextRun = Extract<Run, { readonly text: object }>

type PageRun = Extract<Run, { readonly page: string }>

const fieldRun = (run: Run): FieldRun | undefined => ("field" in run ? run : undefined)
const textRun = (run: Run): TextRun | undefined => ("text" in run ? run : undefined)
const pageRun = (run: Run): PageRun | undefined => ("page" in run ? run : undefined)

function RunContent(props: {
  readonly run: Run
  readonly choices: ReadonlyArray<FieldChoice>
  readonly onChange: (run: Run, tag?: string) => void
}) {
  const { t } = useSpeech()

  return (
    <>
      <Show when={textRun(props.run)}>
        {(run) => (
          <LocalizedField
            label={t("text")}
            value={run().text}
            onChange={(text) => props.onChange({ ...run(), text }, "text")}
          />
        )}
      </Show>
      <Show when={fieldRun(props.run)}>
        {(run) => (
          <BoundField
            field={run().field}
            format={formatKey(run().format)}
            choices={props.choices}
            // Another field may not suit the format, so it starts with its usual one.
            onField={(field) => props.onChange(put({ ...run(), field }, "format", undefined))}
            onFormat={(format) => props.onChange(put(run(), "format", formatOf(format)))}
          />
        )}
      </Show>
      <Show when={pageRun(props.run)}>
        {(run) => (
          <ChoiceField
            label={t("page")}
            value={run().page}
            options={[
              { value: "number", label: t("pageNumber") },
              { value: "total", label: t("pageTotal") },
            ]}
            onChange={(page) => props.onChange({ ...run(), page })}
          />
        )}
      </Show>
    </>
  )
}

const looks = ["bold", "italic", "underline"] as const

function RunLook(props: {
  readonly run: Run
  readonly onChange: (run: Run, tag?: string) => void
}) {
  const { t } = useSpeech()

  return (
    <>
      <div class={styles.actions}>
        {looks.map((look) => (
          <CheckField
            label={t(look)}
            checked={props.run[look] === true}
            onChange={(on) => props.onChange(put(props.run, look, on ? true : undefined))}
          />
        ))}
      </div>
      <ColorField
        label={t("color")}
        none={t("inherit")}
        value={props.run.color}
        onChange={(color) => props.onChange(put(props.run, "color", color), "color")}
      />
    </>
  )
}

/** The words, fields, and page numbers of one text, in order. */
export function RunsEditor(props: {
  readonly runs: ReadonlyArray<Run>
  readonly choices: ReadonlyArray<FieldChoice>
  readonly onChange: (runs: ReadonlyArray<Run>, tag?: string) => void
}) {
  const { t } = useSpeech()
  const add = (run: Run) => props.onChange([...props.runs, run])
  const firstField = () => props.choices.find(isValue)?.path

  return (
    <>
      <EditableList name={t("content")} items={props.runs} onChange={props.onChange}>
        {(run, change) => (
          <>
            <RunContent run={run()} choices={props.choices} onChange={change} />
            <RunLook run={run()} onChange={change} />
          </>
        )}
      </EditableList>
      <div class={styles.actions}>
        <Button size="compact" onClick={() => add({ text: { id: "" } })}>
          {t("addText")}
        </Button>
        <Show when={firstField()}>
          {(field) => (
            <Button size="compact" onClick={() => add({ field: field() })}>
              {t("addField")}
            </Button>
          )}
        </Show>
        <Button size="compact" onClick={() => add({ page: "number" })}>
          {t("addPage")}
        </Button>
      </div>
    </>
  )
}

type Weight = "" | "yes" | "no"

const weightOf = (value: boolean | undefined): Weight =>
  value === undefined ? "" : value ? "yes" : "no"

function WeightField(props: {
  readonly label: string
  readonly value: boolean | undefined
  readonly onChange: (value: boolean | undefined) => void
}) {
  const { t, say } = useSpeech()

  return (
    <ChoiceField<Weight>
      label={props.label}
      value={weightOf(props.value)}
      options={[
        { value: "", label: t("inherit") },
        { value: "yes", label: say({ id: "Ya", en: "Yes" }) },
        { value: "no", label: say({ id: "Tidak", en: "No" }) },
      ]}
      onChange={(value) => props.onChange(value === "" ? undefined : value === "yes")}
    />
  )
}

/** Sets one property of letters, or takes it away. */
export type SetLetter = <Key extends keyof TextStyleChange>(
  key: Key,
  value: TextStyleChange[Key] | undefined,
  tag?: string,
) => void

interface LettersProps {
  readonly value: TextStyleChange | undefined
  readonly set: SetLetter
}

export const fonts = [
  { value: "sans", label: "Noto Sans" },
  { value: "serif", label: "Noto Serif" },
  { value: "mono", label: "Noto Sans Mono" },
] as const

/** Letters: what is left empty comes from the named style, and then from the form. */
export function LetterFields(props: LettersProps) {
  const { t } = useSpeech()
  const value = () => props.value ?? {}

  return (
    <>
      <ChoiceField
        label={t("font")}
        value={value().font ?? ""}
        options={[{ value: "", label: t("inherit") }, ...fonts]}
        onChange={(font) => props.set("font", font === "" ? undefined : font)}
      />
      <Pair>
        <NumberField
          label={t("fontSize")}
          optional
          placeholder={t("inherit")}
          min={4}
          max={96}
          value={value().size}
          onChange={(size) => props.set("size", size)}
        />
        <NumberField
          label={t("tracking")}
          optional
          placeholder={t("inherit")}
          min={-1}
          max={10}
          value={value().tracking}
          onChange={(tracking) => props.set("tracking", tracking)}
        />
        <WeightField
          label={t("bold")}
          value={value().bold}
          onChange={(on) => props.set("bold", on)}
        />
        <WeightField
          label={t("italic")}
          value={value().italic}
          onChange={(on) => props.set("italic", on)}
        />
      </Pair>
      <ColorField
        label={t("color")}
        none={t("inherit")}
        value={value().color}
        onChange={(color) => props.set("color", color, "text-color")}
      />
    </>
  )
}

/** How the lines of a text stand. */
export function ParagraphFields(props: LettersProps) {
  const { t, say } = useSpeech()
  const value = () => props.value ?? {}

  return (
    <>
      <ChoiceField
        label={t("textAlign")}
        value={value().align ?? ""}
        options={[
          { value: "", label: t("inherit") },
          { value: "start", label: say({ id: "Kiri", en: "Left" }) },
          { value: "center", label: say({ id: "Tengah", en: "Centre" }) },
          { value: "end", label: say({ id: "Kanan", en: "Right" }) },
          { value: "justify", label: say({ id: "Kiri dan kanan", en: "Both sides" }) },
        ]}
        onChange={(align) => props.set("align", align === "" ? undefined : align)}
      />
      <NumberField
        label={t("lineHeight")}
        optional
        placeholder={t("inherit")}
        min={1}
        max={3}
        value={value().lineHeight}
        onChange={(height) => props.set("lineHeight", height)}
      />
    </>
  )
}

/** The letters and lines of something inside a part, such as a label or the head of a table. */
export function TextStyleEditor(props: {
  readonly value: TextStyleChange | undefined
  readonly onChange: (value: TextStyleChange | undefined, tag?: string) => void
}) {
  const set: SetLetter = (key, next, tag) => props.onChange(withLetter(props.value, key, next), tag)

  return (
    <>
      <LetterFields value={props.value} set={set} />
      <ParagraphFields value={props.value} set={set} />
    </>
  )
}

/** The named styles of the template, for a part to follow. */
export const useStyleOptions = (): (() => ReadonlyArray<Option<string>>) => {
  const { template } = useDesigner()
  const { t } = useSpeech()

  return () => [
    { value: "", label: t("noStyle") },
    ...template().styles.map(({ id, name }) => ({ value: id, label: name })),
  ]
}
