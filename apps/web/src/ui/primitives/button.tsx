import type { JSX } from "@solidjs/web"
import { omit } from "solid-js"
import { cn } from "../internal/classes.ts"
import { control } from "../recipes/control.ts"

type ButtonBaseProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "class" | "aria-label"> & {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "bar"
  size?: "md" | "sm" | "compact"
  loading?: boolean
  class?: JSX.ClassValue
}

export type ButtonProps = ButtonBaseProps &
  (
    | { iconOnly: true; "aria-label": string }
    | { iconOnly?: false | undefined; "aria-label"?: string }
  )

const kinds = {
  primary: "action",
  secondary: "secondary",
  ghost: "ghost",
  danger: "danger",
  bar: "bar",
} as const

const styles = {
  loading: cn("cursor-wait disabled:cursor-wait"),
  // A quick turn reads as a quick load. The label already says "Loading", so reduced motion
  // drops the spinner instead of slowing it.
  spinner: cn(
    "size-3.5 shrink-0 rounded-full border-2 border-current border-r-transparent animate-turn motion-reduce:hidden",
  ),
  iconOnly: cn("px-0 min-w-11"),
  compactIcon: cn("px-0 min-w-7 pointer-coarse:min-w-11"),
}

// An icon-only button is square, and a loading one waits.
const buttonClass = (props: ButtonProps) => {
  const size = props.size ?? "md"

  return cn(
    control({ kind: kinds[props.variant ?? "secondary"], size }),
    props.loading && styles.loading,
    props.iconOnly && (size === "compact" ? styles.compactIcon : styles.iconOnly),
    props.class,
  )
}

export function Button(props: ButtonProps) {
  const buttonProps = omit(props, "variant", "size", "loading", "iconOnly", "class", "children")

  return (
    <button
      {...buttonProps}
      aria-busy={props.loading ? "true" : undefined}
      disabled={props.disabled || props.loading}
      class={buttonClass(props)}
    >
      {props.loading ? (
        <>
          <span class={styles.spinner} aria-hidden="true" />
          Loading…
        </>
      ) : (
        props.children
      )}
    </button>
  )
}
