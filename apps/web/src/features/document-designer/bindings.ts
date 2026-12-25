import * as Predicate from "effect/Predicate"
import type {
  Condition,
  DocumentContract,
  DocumentData,
  DocumentValue,
  Run,
  TemplateNode,
} from "../../../../../framework/foundation/document-template/mod.ts"
import type { NodeOf, Part, Parts, Table } from "./model.ts"

/** Which part reads which field, and what the sample has there. */
export interface Binding {
  readonly part: string
  readonly field: string
  /** The lists around the field, the outermost first. */
  readonly lists: ReadonlyArray<string>
}

const ofRuns = (runs: ReadonlyArray<Run>) =>
  runs.flatMap((run) => ("field" in run ? [run.field] : []))

const ofCondition = (condition: Condition | undefined) =>
  condition?.tests.map((test) => test.field) ?? []

/** What a table reads from the document, and what it reads from each of its rows. */
const ofTable = (table: Table) => ({
  outside: [
    table.list,
    ...(table.totals ?? []).flatMap((total) => [total.field, ...ofCondition(total.when)]),
    ...table.columns.flatMap((column) => ofCondition(column.when)),
  ],
  inside: [
    ...table.columns.flatMap((column) => ofRuns(column.runs)),
    ...ofRuns(table.note ?? []),
    ...(table.group === undefined ? [] : [table.group.field, ...ofRuns(table.group.runs)]),
    ...(table.group?.subtotal === undefined ? [] : [table.group.subtotal.field]),
    ...(table.carry === undefined ? [] : [table.carry.field]),
  ],
})

const ofSignature = (node: NodeOf<"signature">) => [...ofRuns(node.role), ...ofRuns(node.signer)]

const ofNode = (node: TemplateNode): ReadonlyArray<string> => {
  if (node.kind === "text") return ofRuns(node.runs)

  if (node.kind === "field" || node.kind === "barcode") return [node.field]

  if (node.kind === "signature") return ofSignature(node)

  return node.kind === "group" && node.repeat !== undefined ? [node.repeat] : []
}

const bindingsIn = (part: Part): ReadonlyArray<Binding> => {
  if (part.kind === "master") return []

  const read = (fields: ReadonlyArray<string>, lists: ReadonlyArray<string>) =>
    [...new Set(fields)].map((field) => ({ part: part.id, field, lists }))

  const own = ofCondition(part.value.when)

  if (part.kind === "section") return read(own, part.lists)

  if (part.value.kind !== "table") return read([...ofNode(part.value), ...own], part.lists)
  const { outside, inside } = ofTable(part.value)

  return [
    ...read([...outside, ...own], part.lists),
    ...read(inside, [...part.lists, part.value.list]),
  ]
}

export const bindingsOf = (parts: Parts): ReadonlyArray<Binding> =>
  [...parts.values()].flatMap(bindingsIn)

const isData = (value: DocumentValue | undefined): value is DocumentData =>
  Predicate.isObject(value) && !Array.isArray(value)

const follow = (data: DocumentData, path: string): DocumentValue | undefined => {
  let found: DocumentValue | undefined = data

  for (const name of path.split(".")) found = isData(found) ? found[name] : undefined

  return found
}

/** The value a field has in a sample; in a list, that of its first row. A list gives its rows. */
export const sampleOf = (
  contract: DocumentContract,
  sample: string,
  { field, lists }: Pick<Binding, "field" | "lists">,
): DocumentValue | undefined => {
  const data = contract.samples.find((one) => one.name === sample)?.data ?? {}
  const places = [data]

  for (const list of lists) {
    const rows = places.map((place) => follow(place, list)).find(Array.isArray)
    const first: DocumentValue | undefined = rows?.[0]

    if (isData(first)) places.unshift(first)
  }

  return places.map((place) => follow(place, field)).find((value) => value !== undefined)
}
