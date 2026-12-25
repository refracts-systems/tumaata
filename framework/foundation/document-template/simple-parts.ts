import type { TemplateProblem } from "./check.ts"
import type { SimpleForm } from "./simple.ts"

/**
 * The parts of a simple form by id. An id is the same in an edit, in a problem, and on the screen, so
 * a program that reads one can use it in the others.
 */

/** Lists whose items a tenant orders. A fact and a column go by their field, a closing by its place. */
export const simpleLists = ["facts", "columns", "closing"] as const

export type SimpleList = (typeof simpleLists)[number]

/** Settings that are a part of their own. The rest belong to the part `form`. */
export const simpleGroups = [
  "paper",
  "look",
  "logo",
  "title",
  "head",
  "lines",
  "amounts",
  "note",
  "terms",
] as const satisfies ReadonlyArray<keyof SimpleForm>

export type SimpleGroup = (typeof simpleGroups)[number]

/** `facts.dueDate`, `columns.quantity`, or `closing.1`. */
export const simpleItemId = (form: SimpleForm, list: SimpleList, index: number) =>
  list === "closing" ? `closing.${index + 1}` : `${list}.${form[list][index]?.field ?? index + 1}`

export const simpleItemAt = (form: SimpleForm, id: string) => {
  const list = simpleLists.find((name) => id.startsWith(`${name}.`))

  if (list === undefined) return undefined
  const index = form[list].findIndex((_, order) => simpleItemId(form, list, order) === id)

  return index === -1 ? undefined : { list, index }
}

const lists = new Map<string, SimpleList>([
  ["fact", "facts"],
  ["column", "columns"],
  ["closing", "closing"],
])

const renamed = new Map([
  ["in-words", "words"],
  ["terms-title", "terms"],
  ["terms-text", "terms"],
])

/** The part of the form that a node of the template it builds comes from. */
export const simplePartOf = (form: SimpleForm, node: string) => {
  const [prefix = "", order] = node.split("-")
  const list = lists.get(prefix)

  return list === undefined || order === undefined
    ? (renamed.get(node) ?? node)
    : simpleItemId(form, list, Number(order) - 1)
}

/** The problems of the template a form builds, by the parts of the form. */
export const byPart = (
  form: SimpleForm,
  problems: ReadonlyArray<TemplateProblem>,
): ReadonlyArray<TemplateProblem> =>
  problems.map((problem) => ({ ...problem, node: simplePartOf(form, problem.node) }))
