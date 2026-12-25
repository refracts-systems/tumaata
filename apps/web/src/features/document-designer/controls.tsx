import type { JSX } from "@solidjs/web"
import { createContext, createUniqueId, For, Show, untrack, useContext } from "solid-js"
import { Icon } from "../../ui/icons/index.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { FormField } from "../../ui/primitives/form-field.tsx"
import { Input } from "../../ui/primitives/input.tsx"
import { Select, type SelectOption } from "../../ui/primitives/select.tsx"
import { TextArea } from "../../ui/primitives/text-area.tsx"
import { useSpeech } from "./language.ts"

/** The inputs of the property panel. Each says its new value and holds none of its own. */

/** How labels stand in the dense panels of the workbench. A dialog has none and stays roomy. */
export const FieldLayout = createContext<"row" | "stack" | null>(null)

/** What the inputs of one field need to be as dense as their panel. */
const useDensity = () => {
  const layout = useContext(FieldLayout)

  return { compact: layout !== null, layout: layout ?? undefined }
}

export function PropertyGroup(props: {
  readonly title: string
  readonly closed?: boolean
  readonly children: JSX.Element
}) {
  return (
    <details class={styles.group} open={untrack(() => props.closed) !== true}>
      <summary class={styles.groupTitle}>{props.title}</summary>
      <div class={styles.fields}>{props.children}</div>
    </details>
  )
}

/** Two fields beside each other. Their labels stand above them, because a row has no room. */
export function Pair(props: { readonly children: JSX.Element }) {
  const { compact } = useDensity()

  return (
    <div class={styles.pair}>
      <FieldLayout value={compact ? "stack" : null}>{props.children}</FieldLayout>
    </div>
  )
}

export function TextField(props: {
  readonly label: string
  readonly value: string | undefined
  readonly placeholder?: string | undefined
  readonly maxLength?: number
  readonly onChange: (value: string) => void
}) {
  const { compact, layout } = useDensity()

  return (
    <FormField label={props.label} compact={layout}>
      {(control) => (
        <Input
          {...control}
          compact={compact}
          value={props.value ?? ""}
          placeholder={props.placeholder}
          maxlength={props.maxLength ?? 4000}
          onInput={(event) => props.onChange(event.currentTarget.value)}
        />
      )}
    </FormField>
  )
}

/** Words over several lines. The page keeps the line breaks. */
export function AreaField(props: {
  readonly label: string
  readonly value: string | undefined
  readonly maxLength?: number
  readonly rows?: number
  /** For text a program reads too: every letter has the same width. */
  readonly code?: boolean
  readonly onChange: (value: string) => void
}) {
  return (
    <FormField label={props.label}>
      {(control) => (
        <TextArea
          {...control}
          code={props.code === true}
          rows={props.rows ?? 4}
          value={props.value ?? ""}
          maxlength={props.maxLength}
          onInput={(event) => props.onChange(event.currentTarget.value)}
        />
      )}
    </FormField>
  )
}

const shown = (value: number | undefined) => (value === undefined ? "" : String(value))

interface NumberFieldProps {
  readonly label: string
  readonly value: number | undefined
  readonly min: number
  readonly max: number
  /** An empty input takes the value away. */
  readonly optional?: boolean
  readonly placeholder?: string
  readonly onChange: (value: number | undefined) => void
}

/** The number a person typed, inside the limits, or what stood there when it is not a number. */
const typed = (text: string, props: NumberFieldProps) => {
  const trimmed = text.trim().replace(",", ".")

  if (trimmed === "") return props.optional === true ? undefined : props.value
  const value = Number(trimmed)

  if (!Number.isFinite(value)) return props.value

  return Math.min(props.max, Math.max(props.min, Math.round(value * 100) / 100))
}

export function NumberField(props: NumberFieldProps) {
  const { compact, layout } = useDensity()

  return (
    <FormField label={props.label} compact={layout}>
      {(control) => (
        <Input
          {...control}
          compact={compact}
          inputmode="decimal"
          value={shown(props.value)}
          placeholder={props.placeholder}
          onChange={(event) => {
            const next = typed(event.currentTarget.value, props)
            // The input shows what was kept, also when that is what it already was.
            event.currentTarget.value = shown(next)

            if (next !== props.value) props.onChange(next)
          }}
        />
      )}
    </FormField>
  )
}

export function ChoiceField<Value extends string>(props: {
  readonly label: string
  readonly value: Value
  readonly options: ReadonlyArray<SelectOption & { readonly value: Value }>
  readonly onChange: (value: Value) => void
}) {
  const choose = (value: string) => {
    const option = props.options.find((one) => one.value === value)

    if (option !== undefined) props.onChange(option.value)
  }

  const { compact, layout } = useDensity()

  return (
    <FormField label={props.label} compact={layout}>
      {(control) => (
        <Select
          {...control}
          compact={compact}
          value={props.value}
          options={props.options}
          onChange={(event) => choose(event.currentTarget.value)}
        />
      )}
    </FormField>
  )
}

export function CheckField(props: {
  readonly label: string
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
}) {
  return (
    <label class={styles.check}>
      <input
        type="checkbox"
        class={styles.checkBox}
        checked={props.checked}
        onChange={(event) => props.onChange(event.currentTarget.checked)}
      />
      {props.label}
    </label>
  )
}

/** A colour, or none when it may be left out. */
export function ColorField(props: {
  readonly label: string
  readonly value: string | undefined
  readonly none?: string
  readonly start?: string
  readonly onChange: (value: string | undefined) => void
}) {
  const id = createUniqueId()
  const { layout } = useDensity()

  return (
    <div class={styles.fields}>
      <Show when={props.none}>
        {(none) => (
          <CheckField
            label={`${props.label}: ${none()}`}
            checked={props.value === undefined}
            onChange={(empty) => props.onChange(empty ? undefined : (props.start ?? "#111111"))}
          />
        )}
      </Show>
      <Show when={props.value}>
        {(value) => (
          <FormField id={id} label={props.label} compact={layout}>
            {(control) => (
              <input
                {...control}
                type="color"
                class={styles.swatch}
                value={value()}
                onInput={(event) => props.onChange(event.currentTarget.value)}
              />
            )}
          </FormField>
        )}
      </Show>
    </div>
  )
}

/** The same words in Indonesian and English. */
export function LocalizedField(props: {
  readonly label: string
  readonly value: { readonly id: string; readonly en?: string }
  readonly onChange: (value: { readonly id: string; readonly en?: string }) => void
}) {
  const { t } = useSpeech()

  const change = (id: string, en: string) => props.onChange(en === "" ? { id } : { id, en })

  return (
    <Pair>
      <TextField
        label={`${props.label}: ${t("languageId")}`}
        value={props.value.id}
        onChange={(id) => change(id, props.value.en ?? "")}
      />
      <TextField
        label={`${props.label}: ${t("languageEn")}`}
        value={props.value.en}
        placeholder={props.value.id}
        onChange={(en) => change(props.value.id, en)}
      />
    </Pair>
  )
}

/** One item of a list that can be put in order and taken out. */
export function ListItem(props: {
  readonly name: string
  readonly index: number
  readonly count: number
  readonly onMove: (by: -1 | 1) => void
  readonly onRemove?: (() => void) | undefined
  readonly children: JSX.Element
}) {
  const { t } = useSpeech()

  const label = () => `${props.name} ${props.index + 1}`

  return (
    <li class={styles.item} aria-label={label()}>
      <div class={styles.itemBar}>
        <span class={styles.itemName}>{label()}</span>
        <span class={styles.itemActions}>
          <Button
            iconOnly
            size="compact"
            variant="ghost"
            disabled={props.index === 0}
            aria-label={`${t("moveUp")}: ${label()}`}
            onClick={() => props.onMove(-1)}
          >
            <Icon name="direction.up" size="sm" />
          </Button>
          <Button
            iconOnly
            size="compact"
            variant="ghost"
            disabled={props.index === props.count - 1}
            aria-label={`${t("moveDown")}: ${label()}`}
            onClick={() => props.onMove(1)}
          >
            <Icon name="direction.down" size="sm" />
          </Button>
          <Show when={props.onRemove}>
            {(remove) => (
              <Button
                iconOnly
                size="compact"
                variant="ghost"
                aria-label={`${t("remove")}: ${label()}`}
                onClick={() => remove()()}
              >
                <Icon name="action.delete" size="sm" />
              </Button>
            )}
          </Show>
        </span>
      </div>
      {props.children}
    </li>
  )
}

const withMoved = <Item,>(items: ReadonlyArray<Item>, index: number, by: -1 | 1) => {
  const next = [...items]
  const [item] = next.splice(index, 1)

  if (item !== undefined) next.splice(index + by, 0, item)

  return next
}

/** A list whose items are edited in place. The least number of items cannot be taken out. */
export function EditableList<Item>(props: {
  readonly name: string
  readonly items: ReadonlyArray<Item>
  readonly least?: number
  readonly onChange: (items: ReadonlyArray<Item>, tag?: string) => void
  readonly children: (item: () => Item, change: (item: Item, tag?: string) => void) => JSX.Element
}) {
  return (
    <ul class={[styles.list, styles.fields]}>
      <For each={props.items} keyed={false}>
        {(item, index) => (
          <ListItem
            name={props.name}
            index={index}
            count={props.items.length}
            onMove={(by) => props.onChange(withMoved(props.items, index, by))}
            onRemove={
              props.items.length > (props.least ?? 0)
                ? () => props.onChange(props.items.filter((_, order) => order !== index))
                : undefined
            }
          >
            {untrack(() => props.children)(item, (next, tag) =>
              props.onChange(
                props.items.map((one, order) => (order === index ? next : one)),
                tag === undefined ? undefined : `${tag}:${index}`,
              ),
            )}
          </ListItem>
        )}
      </For>
    </ul>
  )
}
