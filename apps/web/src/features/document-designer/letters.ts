import {
  defaultTextStyle,
  type FormTemplate,
  type TemplateNode,
  type TextStyle,
  type TextStyleChange,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { mapNodes, put } from "./model.ts"

/** The letters of a part as they print, and one change to the letters of several parts. */

/** A group has no words of its own, and its children do not follow its letters. */
export const hasLetters = (node: TemplateNode) =>
  node.kind === "text" ||
  node.kind === "field" ||
  node.kind === "table" ||
  node.kind === "signature"

/** The form's letters, then those of the named style, then the part's own. */
export const lettersOf = (template: FormTemplate, node: TemplateNode | undefined): TextStyle => ({
  ...defaultTextStyle,
  ...template.text,
  ...template.styles.find((style) => style.id === node?.style)?.text,
  ...node?.text,
})

/** Sets one property, or takes it away. A change without a property is no change at all. */
export const withLetter = <Key extends keyof TextStyleChange>(
  text: TextStyleChange | undefined,
  key: Key,
  value: TextStyleChange[Key] | undefined,
): TextStyleChange | undefined => {
  const next = put(text ?? {}, key, value)

  return Object.keys(next).length === 0 ? undefined : next
}

const changeNodes = (
  template: FormTemplate,
  ids: ReadonlySet<string>,
  change: (node: TemplateNode) => TemplateNode,
) => mapNodes(template, (node) => (ids.has(node.id) && hasLetters(node) ? change(node) : node))

/** Changes the letters of the parts, or those of the form when no part is named. */
export const restyle = <Key extends keyof TextStyleChange>(
  template: FormTemplate,
  ids: ReadonlyArray<string>,
  key: Key,
  value: TextStyleChange[Key] | undefined,
): FormTemplate =>
  ids.length === 0
    ? put(template, "text", withLetter(template.text, key, value))
    : changeNodes(template, new Set(ids), (node) =>
        put(node, "text", withLetter(node.text, key, value)),
      )

/** Lets the parts follow a named style. What a person set on a part itself still wins. */
export const follow = (
  template: FormTemplate,
  ids: ReadonlyArray<string>,
  style: string | undefined,
): FormTemplate => changeNodes(template, new Set(ids), (node) => put(node, "style", style))

export const isUnderlined = (node: TemplateNode | undefined) =>
  node?.kind === "text" && node.runs.length > 0 && node.runs.every((run) => run.underline === true)

/** Only the stretches of a text can be underlined. */
export const underline = (
  template: FormTemplate,
  ids: ReadonlyArray<string>,
  on: boolean,
): FormTemplate =>
  changeNodes(template, new Set(ids), (node) =>
    node.kind === "text"
      ? { ...node, runs: node.runs.map((run) => put(run, "underline", on ? true : undefined)) }
      : node,
  )
