import type { JSX } from "@solidjs/web"
import { omit } from "solid-js"
import { cn } from "../internal/classes.ts"
import { control } from "../recipes/control.ts"

const lines = cn("whitespace-pre-wrap py-2")
const code = cn("font-mono text-xs")

interface TextAreaProps extends Omit<JSX.TextareaHTMLAttributes<HTMLTextAreaElement>, "class"> {
  readonly code: boolean
}

/** Text of several lines, with the look of the other fields. */
export function TextArea(props: TextAreaProps) {
  const rest = omit(props, "code")

  return <textarea {...rest} class={[control({ kind: "input" }), lines, props.code && code]} />
}
