import type { JSX } from "@solidjs/web"
import { omit } from "solid-js"
import { control } from "../recipes/control.ts"

type InputProps = Omit<JSX.InputHTMLAttributes<HTMLInputElement>, "class"> & {
  class?: JSX.ClassValue
  /** For the workbench of the form designer. */
  compact?: boolean
}

const sizeOf = (compact: boolean | undefined) => (compact === true ? "compact" : "md")

export function Input(props: InputProps) {
  return (
    <input
      {...omit(props, "class", "compact")}
      class={[control({ kind: "input", size: sizeOf(props.compact) }), props.class]}
    />
  )
}
