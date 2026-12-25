import * as Predicate from "effect/Predicate"
import type { JSX } from "@solidjs/web"
import { createUniqueId, untrack } from "solid-js"
import { cn } from "../internal/classes.ts"

export interface FormFieldProps {
  readonly id?: string
  readonly label: string
  readonly helperText?: string
  readonly error?: string
  readonly required?: boolean
  /** For the workbench of the form designer: beside the control, or above it in small letters. */
  readonly compact?: "row" | "stack" | undefined
  readonly children:
    | JSX.Element
    | ((props: { id: string; "aria-describedby"?: string; "aria-invalid"?: "true" }) => JSX.Element)
}

const styles = {
  roomy: cn("flex flex-col gap-2"),
  row: cn("grid grid-cols-property items-center gap-x-2"),
  stack: cn("flex flex-col justify-end gap-0.5 min-w-0"),
  label: cn("type-field-label"),
  compactLabel: cn("text-xs leading-xs text-muted wrap-anywhere"),
  help: cn("type-helper text-muted"),
  error: cn("type-helper text-danger"),
}

/** The help and the error under a control, which names them as its description. */
function Notes(
  props: Pick<FormFieldProps, "helperText" | "error"> & {
    readonly helpId: string
    readonly errorId: string
  },
) {
  return (
    <>
      {props.helperText && (
        <div class={styles.help} id={props.helpId}>
          {props.helperText}
        </div>
      )}
      {props.error && (
        <div class={styles.error} id={props.errorId} role="alert">
          {props.error}
        </div>
      )}
    </>
  )
}

export function FormField(props: FormFieldProps) {
  const id = untrack(() => props.id) ?? createUniqueId()
  const children = untrack(() => props.children)
  const descriptionId = `${id}-help`
  const errorId = `${id}-error`

  const describedBy = () =>
    [props.helperText && descriptionId, props.error && errorId].filter(Boolean).join(" ") ||
    undefined

  // The control renders once; its ARIA attributes are getters so a spread onto it still updates.
  const controlProps = {
    id,
    get "aria-describedby"() {
      return describedBy()
    },
    get "aria-invalid"() {
      return props.error ? ("true" as const) : undefined
    },
  }

  const layout = () => props.compact ?? "roomy"

  return (
    <div class={styles[layout()]}>
      <label class={layout() === "roomy" ? styles.label : styles.compactLabel} for={id}>
        {props.label}
        {props.required && <span aria-hidden="true">*</span>}
      </label>
      {Predicate.isFunction(children) ? untrack(() => children(controlProps)) : children}
      <Notes {...props} helpId={descriptionId} errorId={errorId} />
    </div>
  )
}
