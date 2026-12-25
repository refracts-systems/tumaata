import { Show } from "solid-js"
import type {
  ColumnWidth,
  TableColumn,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { ConditionEditor, StrokeEditor } from "./box-properties.tsx"
import { fieldOptions, formatKey, formatOf } from "./choices.ts"
import {
  CheckField,
  ChoiceField,
  ColorField,
  EditableList,
  LocalizedField,
  NumberField,
  Pair,
  PropertyGroup,
} from "./controls.tsx"
import { useSpeech } from "./language.ts"
import { type FieldChoice, isAmount, isList, isValue, newId, put, type Table } from "./model.ts"
import { useDesigner } from "./state.ts"
import { BoundField, RunsEditor, TextStyleEditor } from "./text-properties.tsx"

export interface TableEditorProps {
  readonly table: Table
  readonly onChange: (table: Table, tag?: string) => void
}

export function WidthEditor(props: {
  readonly width: ColumnWidth | undefined
  readonly onChange: (width: ColumnWidth) => void
}) {
  const { t } = useSpeech()
  const width = (): ColumnWidth => props.width ?? { unit: "share", value: 1 }

  const amount = () => {
    const now = width()

    return now.unit === "content" ? undefined : now.value
  }

  return (
    <Pair>
      <ChoiceField
        label={t("widthRule")}
        value={width().unit}
        options={[
          { value: "share", label: t("unitShare") },
          { value: "mm", label: t("unitMm") },
          { value: "content", label: t("unitContent") },
        ]}
        onChange={(unit) =>
          props.onChange(unit === "content" ? { unit } : { unit, value: unit === "mm" ? 30 : 1 })
        }
      />
      <Show when={amount() !== undefined}>
        <NumberField
          label={t("widthValue")}
          min={width().unit === "mm" ? 1 : 0.1}
          max={width().unit === "mm" ? 420 : 100}
          value={amount()}
          onChange={(value) => {
            const { unit } = width()

            if (unit !== "content") props.onChange({ unit, value: value ?? 1 })
          }}
        />
      </Show>
    </Pair>
  )
}

function ColumnEditor(props: {
  readonly column: TableColumn
  readonly rows: ReadonlyArray<FieldChoice>
  readonly outer: ReadonlyArray<FieldChoice>
  readonly onChange: (column: TableColumn, tag?: string) => void
}) {
  const { t, say } = useSpeech()

  return (
    <details class={styles.fold}>
      <summary class={styles.itemTitle}>{say(props.column.header) || t("column")}</summary>
      <LocalizedField
        label={t("header")}
        value={props.column.header}
        onChange={(header) => props.onChange({ ...props.column, header }, "header")}
      />
      <WidthEditor
        width={props.column.width}
        onChange={(width) => props.onChange({ ...props.column, width })}
      />
      <RunsEditor
        runs={props.column.runs}
        choices={props.rows}
        onChange={(runs, tag) => props.onChange({ ...props.column, runs }, tag)}
      />
      <PropertyGroup closed title={t("text")}>
        <TextStyleEditor
          value={props.column.text}
          onChange={(text, tag) => props.onChange(put(props.column, "text", text), tag)}
        />
      </PropertyGroup>
      <PropertyGroup closed title={t("condition")}>
        <ConditionEditor
          condition={props.column.when}
          choices={props.outer}
          onChange={(when, tag) => props.onChange(put(props.column, "when", when), tag)}
        />
      </PropertyGroup>
    </details>
  )
}

function ColumnsGroup(props: TableEditorProps & { readonly rows: ReadonlyArray<FieldChoice> }) {
  const { t } = useSpeech()
  const designer = useDesigner()

  const add = () => {
    const first = props.rows.find(isValue)

    if (first === undefined) return

    props.onChange({
      ...props.table,
      columns: [
        ...props.table.columns,
        {
          id: newId(designer.template(), "column"),
          header: first.label,
          width: { unit: "content" },
          runs: [{ field: first.path }],
        },
      ],
    })
  }

  return (
    <PropertyGroup title={t("columns")}>
      <EditableList
        name={t("column")}
        items={props.table.columns}
        least={1}
        onChange={(columns, tag) => props.onChange({ ...props.table, columns }, tag)}
      >
        {(column, change) => (
          <ColumnEditor
            column={column()}
            rows={props.rows}
            outer={designer.choices(props.table.id)}
            onChange={change}
          />
        )}
      </EditableList>
      <Show when={props.table.columns.length < 20}>
        <Button size="sm" onClick={add}>
          {t("addColumn")}
        </Button>
      </Show>
    </PropertyGroup>
  )
}

function HeaderGroup(props: TableEditorProps) {
  const { t } = useSpeech()

  return (
    <PropertyGroup closed title={t("header")}>
      <CheckField
        label={t("showHeader")}
        checked={props.table.header !== undefined}
        onChange={(on) =>
          props.onChange(put(props.table, "header", on ? { repeat: true } : undefined))
        }
      />
      <Show when={props.table.header}>
        {(header) => (
          <>
            <CheckField
              label={t("repeatHeader")}
              checked={header().repeat}
              onChange={(repeat) =>
                props.onChange({ ...props.table, header: { ...header(), repeat } })
              }
            />
            <ColorField
              label={t("headerFill")}
              none={t("none")}
              start="#f1eee6"
              value={header().box?.fill}
              onChange={(fill) =>
                props.onChange(
                  {
                    ...props.table,
                    header: put(
                      header(),
                      "box",
                      fill === undefined ? undefined : { ...header().box, fill },
                    ),
                  },
                  "header-fill",
                )
              }
            />
            <TextStyleEditor
              value={header().text}
              onChange={(text, tag) =>
                props.onChange({ ...props.table, header: put(header(), "text", text) }, tag)
              }
            />
          </>
        )}
      </Show>
    </PropertyGroup>
  )
}

function LinesGroup(props: TableEditorProps) {
  const { t } = useSpeech()
  const lines = () => props.table.lines

  return (
    <PropertyGroup closed title={t("lines")}>
      <ChoiceField
        label={t("lines")}
        value={lines().kind}
        options={[
          { value: "none", label: t("none") },
          { value: "rows", label: t("linesRows") },
          { value: "all", label: t("linesAll") },
        ]}
        onChange={(kind) => props.onChange({ ...props.table, lines: { ...lines(), kind } })}
      />
      <Show when={lines().kind !== "none"}>
        <StrokeEditor
          stroke={lines().stroke}
          onChange={(stroke, tag) =>
            props.onChange({ ...props.table, lines: { ...lines(), stroke } }, tag)
          }
        />
      </Show>
      <ColorField
        label={t("stripe")}
        none={t("none")}
        start="#f7f5ef"
        value={props.table.stripe}
        onChange={(stripe) => props.onChange(put(props.table, "stripe", stripe), "stripe")}
      />
      <Pair>
        <NumberField
          label={t("paddingX")}
          min={0}
          max={20}
          value={props.table.padding.x}
          onChange={(x) =>
            props.onChange({ ...props.table, padding: { ...props.table.padding, x: x ?? 0 } })
          }
        />
        <NumberField
          label={t("paddingY")}
          min={0}
          max={20}
          value={props.table.padding.y}
          onChange={(y) =>
            props.onChange({ ...props.table, padding: { ...props.table.padding, y: y ?? 0 } })
          }
        />
      </Pair>
      <CheckField
        label={t("splitRows")}
        checked={props.table.splitRows === true}
        onChange={(on) => props.onChange(put(props.table, "splitRows", on ? true : undefined))}
      />
    </PropertyGroup>
  )
}

/** A field to pick, or nothing. */
function MaybeField(props: {
  readonly label: string
  readonly none: string
  readonly value: string | undefined
  readonly choices: ReadonlyArray<FieldChoice>
  readonly onChange: (field: string | undefined) => void
}) {
  const { say } = useSpeech()

  return (
    <ChoiceField
      label={props.label}
      value={props.value ?? ""}
      options={[
        { value: "", label: props.none },
        ...fieldOptions(props.choices, props.value ?? "", say),
      ]}
      onChange={(field) => props.onChange(field === "" ? undefined : field)}
    />
  )
}

function RowsGroup(props: TableEditorProps & { readonly rows: ReadonlyArray<FieldChoice> }) {
  const { t } = useSpeech()
  const amounts = () => props.rows.filter(isAmount)

  const groupBy = (field: string | undefined) =>
    props.onChange(
      put(
        props.table,
        "group",
        field === undefined ? undefined : { ...props.table.group, field, runs: [{ field }] },
      ),
    )

  return (
    <PropertyGroup closed title={t("rowGroups")}>
      <MaybeField
        label={t("groupBy")}
        none={t("notGrouped")}
        value={props.table.group?.field}
        choices={props.rows.filter(isValue)}
        onChange={groupBy}
      />
      <Show when={props.table.group}>
        {(group) => (
          <>
            <RunsEditor
              runs={group().runs}
              choices={props.rows}
              onChange={(runs, tag) =>
                props.onChange({ ...props.table, group: { ...group(), runs } }, tag)
              }
            />
            <MaybeField
              label={t("subtotal")}
              none={t("none")}
              value={group().subtotal?.field}
              choices={amounts()}
              onChange={(field) =>
                props.onChange({
                  ...props.table,
                  group: put(
                    group(),
                    "subtotal",
                    field === undefined
                      ? undefined
                      : { label: { id: "Jumlah", en: "Subtotal" }, ...group().subtotal, field },
                  ),
                })
              }
            />
            <Show when={group().subtotal}>
              {(subtotal) => (
                <LocalizedField
                  label={t("subtotal")}
                  value={subtotal().label}
                  onChange={(label) =>
                    props.onChange(
                      {
                        ...props.table,
                        group: { ...group(), subtotal: { ...subtotal(), label } },
                      },
                      "subtotal",
                    )
                  }
                />
              )}
            </Show>
          </>
        )}
      </Show>
    </PropertyGroup>
  )
}

function TotalsGroup(props: TableEditorProps) {
  const { t } = useSpeech()
  const designer = useDesigner()
  const outer = () => designer.choices(props.table.id)
  const totals = () => props.table.totals ?? []

  const change = (next: NonNullable<Table["totals"]>, tag?: string) =>
    props.onChange(put(props.table, "totals", next.length === 0 ? undefined : next), tag)

  return (
    <PropertyGroup closed title={t("totals")}>
      <EditableList name={t("total")} items={totals()} onChange={change}>
        {(total, edit) => (
          <>
            <LocalizedField
              label={t("label")}
              value={total().label}
              onChange={(label) => edit({ ...total(), label }, "total")}
            />
            <BoundField
              field={total().field}
              format={formatKey(total().format)}
              choices={outer()}
              onField={(field) => edit(put({ ...total(), field }, "format", undefined))}
              onFormat={(format) => edit(put(total(), "format", formatOf(format)))}
            />
            <PropertyGroup closed title={t("condition")}>
              <ConditionEditor
                condition={total().when}
                choices={outer()}
                onChange={(when, tag) => edit(put(total(), "when", when), tag)}
              />
            </PropertyGroup>
          </>
        )}
      </EditableList>
      <Show when={totals().length < 12 && outer().find(isAmount)}>
        {(first) => (
          <Button
            size="sm"
            onClick={() => change([...totals(), { label: first().label, field: first().path }])}
          >
            {t("addTotal")}
          </Button>
        )}
      </Show>
    </PropertyGroup>
  )
}

function CarryGroup(props: TableEditorProps & { readonly rows: ReadonlyArray<FieldChoice> }) {
  const { t } = useSpeech()

  const start = {
    forward: { id: "Dipindahkan ke halaman berikut", en: "Carried forward" },
    brought: { id: "Pindahan dari halaman sebelumnya", en: "Brought forward" },
  }

  return (
    <PropertyGroup closed title={t("carry")}>
      <MaybeField
        label={t("carryField")}
        none={t("none")}
        value={props.table.carry?.field}
        choices={props.rows.filter(isAmount)}
        onChange={(field) =>
          props.onChange(
            put(
              props.table,
              "carry",
              field === undefined ? undefined : { ...start, ...props.table.carry, field },
            ),
          )
        }
      />
      <Show when={props.table.carry}>
        {(carry) => (
          <>
            <LocalizedField
              label={t("forward")}
              value={carry().forward}
              onChange={(forward) =>
                props.onChange({ ...props.table, carry: { ...carry(), forward } }, "forward")
              }
            />
            <LocalizedField
              label={t("brought")}
              value={carry().brought}
              onChange={(brought) =>
                props.onChange({ ...props.table, carry: { ...carry(), brought } }, "brought")
              }
            />
          </>
        )}
      </Show>
    </PropertyGroup>
  )
}

export function TableEditor(props: TableEditorProps) {
  const { t, say } = useSpeech()
  const designer = useDesigner()
  const rows = () => designer.choices(props.table.id, props.table.list)

  return (
    <>
      <PropertyGroup title={t("table")}>
        <ChoiceField
          label={t("list")}
          value={props.table.list}
          options={fieldOptions(
            designer.choices(props.table.id).filter(isList),
            props.table.list,
            say,
          )}
          onChange={(list) => props.onChange({ ...props.table, list })}
        />
        <LocalizedField
          label={t("noRows")}
          value={props.table.empty ?? { id: "" }}
          onChange={(empty) =>
            props.onChange(put(props.table, "empty", empty.id === "" ? undefined : empty), "empty")
          }
        />
      </PropertyGroup>
      <ColumnsGroup {...props} rows={rows()} />
      <HeaderGroup {...props} />
      <LinesGroup {...props} />
      <PropertyGroup closed title={t("note")}>
        <RunsEditor
          runs={props.table.note ?? []}
          choices={rows()}
          onChange={(note, tag) =>
            props.onChange(put(props.table, "note", note.length === 0 ? undefined : note), tag)
          }
        />
      </PropertyGroup>
      <RowsGroup {...props} rows={rows()} />
      <TotalsGroup {...props} />
      <CarryGroup {...props} rows={rows()} />
    </>
  )
}
