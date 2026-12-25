import type { JSX } from "@solidjs/web"
import { createEffect, omit } from "solid-js"
import { control } from "../recipes/control.ts"

export interface SelectOption {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean
}

export type SelectProps = Omit<
  JSX.SelectHTMLAttributes<HTMLSelectElement>,
  "class" | "children"
> & {
  readonly options: readonly SelectOption[]
  readonly placeholder?: string
  /** The initial choice of an uncontrolled select; unlike `value`, it is never written back over the user's choice. */
  readonly defaultValue?: string
  readonly class?: JSX.ClassValue
  /** For the workbench of the form designer. */
  readonly compact?: boolean
}

export function Select(props: SelectProps) {
  let element: HTMLSelectElement | undefined

  // A list that is made again drops the browser's choice, also when the value stays the same.
  createEffect(
    () => ({ value: props.value, options: props.options }),
    ({ value }) => {
      if (element !== undefined && value !== undefined && value !== null) {
        element.value = String(value)
      }
    },
  )

  return (
    <select
      {...omit(props, "options", "placeholder", "defaultValue", "class", "compact", "ref")}
      ref={[(node) => (element = node), props.ref]}
      class={[
        control({ kind: "input", size: props.compact === true ? "compact" : "md" }),
        props.class,
      ]}
    >
      {props.placeholder && <option value="">{props.placeholder}</option>}
      {props.options.map((option) => (
        <option
          value={option.value}
          disabled={option.disabled}
          defaultSelected={option.value === props.defaultValue}
        >
          {option.label}
        </option>
      ))}
    </select>
  )
}
