import { For, Show } from "solid-js"
import {
  type Box,
  type Condition,
  conditionTests,
  type Stroke,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { fieldOptions, optionsFrom } from "./choices.ts"
import {
  CheckField,
  ChoiceField,
  ColorField,
  EditableList,
  NumberField,
  Pair,
  TextField,
} from "./controls.tsx"
import { useSpeech } from "./language.ts"
import { type FieldChoice, isValue, put } from "./model.ts"
import { conditionWords } from "./words.ts"

const thin: Stroke = { width: 0.75, color: "#1d1d1b", dash: "solid" }

export function StrokeEditor(props: {
  readonly stroke: Stroke
  readonly onChange: (stroke: Stroke, tag?: string) => void
}) {
  const { t } = useSpeech()

  return (
    <>
      <Pair>
        <NumberField
          label={t("thickness")}
          min={0.1}
          max={12}
          value={props.stroke.width}
          onChange={(width) => props.onChange({ ...props.stroke, width: width ?? 0.75 })}
        />
        <ChoiceField
          label={t("dash")}
          value={props.stroke.dash}
          options={[
            { value: "solid", label: t("solid") },
            { value: "dashed", label: t("dashed") },
            { value: "dotted", label: t("dotted") },
          ]}
          onChange={(dash) => props.onChange({ ...props.stroke, dash })}
        />
      </Pair>
      <ColorField
        label={t("color")}
        value={props.stroke.color}
        onChange={(color) =>
          props.onChange({ ...props.stroke, color: color ?? thin.color }, "stroke-color")
        }
      />
    </>
  )
}

const sides = ["top", "right", "bottom", "left"] as const

type Sides = NonNullable<Box["border"]>

/** The lines around a box. One look serves every side that has a line. */
function BorderEditor(props: {
  readonly border: Sides
  readonly onChange: (border: Sides | undefined, tag?: string) => void
}) {
  const { t } = useSpeech()
  const look = () => sides.map((side) => props.border[side]).find((side) => side !== undefined)

  const change = (next: Sides, tag?: string) =>
    props.onChange(Object.keys(next).length === 0 ? undefined : next, tag)

  return (
    <>
      <For each={sides}>
        {(side) => (
          <CheckField
            label={`${t("borders")}: ${t(side)}`}
            checked={props.border[side] !== undefined}
            onChange={(on) => change(put(props.border, side, on ? (look() ?? thin) : undefined))}
          />
        )}
      </For>
      <Show when={look()}>
        {(stroke) => (
          <StrokeEditor
            stroke={stroke()}
            onChange={(next, tag) =>
              change(
                Object.fromEntries(
                  sides.flatMap((side) => (props.border[side] === undefined ? [] : [[side, next]])),
                ),
                tag,
              )
            }
          />
        )}
      </Show>
    </>
  )
}

const noPadding = { top: 0, right: 0, bottom: 0, left: 0 }

export function BoxEditor(props: {
  readonly box: Box | undefined
  readonly onChange: (box: Box | undefined, tag?: string) => void
}) {
  const { t } = useSpeech()
  const box = () => props.box ?? {}

  const set = <Key extends keyof Box>(key: Key, value: Box[Key] | undefined, tag?: string) => {
    const next = put(box(), key, value)
    props.onChange(Object.keys(next).length === 0 ? undefined : next, tag)
  }

  const setPadding = (side: (typeof sides)[number], value: number | undefined) => {
    const next = { ...noPadding, ...box().padding, [side]: value ?? 0 }
    set("padding", sides.every((one) => next[one] === 0) ? undefined : next)
  }

  return (
    <>
      <ColorField
        label={t("fill")}
        none={t("none")}
        start="#f1eee6"
        value={box().fill}
        onChange={(fill) => set("fill", fill, "fill")}
      />
      <BorderEditor
        border={box().border ?? {}}
        onChange={(border, tag) => set("border", border, tag)}
      />
      <NumberField
        label={t("radius")}
        min={0}
        max={50}
        value={box().radius ?? 0}
        onChange={(radius) => set("radius", radius === 0 ? undefined : radius)}
      />
      <Pair>
        <For each={sides}>
          {(side) => (
            <NumberField
              label={`${t("padding")}: ${t(side)}`}
              min={0}
              max={100}
              value={box().padding?.[side] ?? 0}
              onChange={(value) => setPadding(side, value)}
            />
          )}
        </For>
      </Pair>
    </>
  )
}

type Test = Condition["tests"][number]

const needsValue = (test: Test) => test.is !== "present" && test.is !== "empty"

function TestEditor(props: {
  readonly test: Test
  readonly choices: ReadonlyArray<FieldChoice>
  readonly onChange: (test: Test, tag?: string) => void
}) {
  const { t, say } = useSpeech()
  const field = () => props.choices.find((choice) => choice.path === props.test.field)?.field

  /** The values a code can have, so nobody has to know them. */
  const known = () => {
    const chosen = field()

    return chosen !== undefined && "values" in chosen ? chosen.values : undefined
  }

  const compare = (is: Test["is"]) => {
    const next: Test = { ...props.test, is }
    props.onChange(needsValue(next) ? next : put(next, "value", undefined))
  }

  return (
    <>
      <ChoiceField
        label={t("field")}
        value={props.test.field}
        options={fieldOptions(props.choices.filter(isValue), props.test.field, say)}
        onChange={(path) => props.onChange({ ...props.test, field: path })}
      />
      <ChoiceField
        label={t("is")}
        value={props.test.is}
        options={optionsFrom(conditionWords, say).filter(({ value }) =>
          conditionTests.includes(value),
        )}
        onChange={compare}
      />
      <Show when={needsValue(props.test)}>
        <Show
          when={known()}
          fallback={
            <TextField
              label={t("value")}
              maxLength={200}
              value={props.test.value}
              onChange={(value) => props.onChange({ ...props.test, value }, "value")}
            />
          }
        >
          {(values) => (
            <ChoiceField
              label={t("value")}
              value={props.test.value ?? ""}
              options={["", ...values()].map((value) => ({ value, label: value }))}
              onChange={(value) => props.onChange({ ...props.test, value })}
            />
          )}
        </Show>
      </Show>
    </>
  )
}

/** When a part prints. Without a condition it always does. */
export function ConditionEditor(props: {
  readonly condition: Condition | undefined
  readonly choices: ReadonlyArray<FieldChoice>
  readonly onChange: (condition: Condition | undefined, tag?: string) => void
}) {
  const { t } = useSpeech()
  const tests = () => props.condition?.tests ?? []

  const change = (next: ReadonlyArray<Test>, tag?: string) =>
    props.onChange(
      next.length === 0 ? undefined : { match: props.condition?.match ?? "all", tests: next },
      tag,
    )

  return (
    <>
      <Show when={tests().length > 1 && props.condition}>
        {(condition) => (
          <ChoiceField
            label={t("match")}
            value={condition().match}
            options={[
              { value: "all", label: t("matchAll") },
              { value: "any", label: t("matchAny") },
            ]}
            onChange={(match) => props.onChange({ ...condition(), match })}
          />
        )}
      </Show>
      <EditableList name={t("condition")} items={tests()} onChange={change}>
        {(test, edit) => <TestEditor test={test()} choices={props.choices} onChange={edit} />}
      </EditableList>
      <Show when={tests().length < 4 && props.choices.find(isValue)}>
        {(first) => (
          <Button
            size="compact"
            onClick={() => change([...tests(), { field: first().path, is: "present" }])}
          >
            {t("addCondition")}
          </Button>
        )}
      </Show>
    </>
  )
}
