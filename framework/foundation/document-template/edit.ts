import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { type FormDraft, isSimple, SimpleForm } from "./simple.ts"
import { simpleGroups, simpleItemAt } from "./simple-parts.ts"
import { FormTemplate, MasterPage, Section, TableColumn, TemplateNode } from "./template.ts"
import {
  canStand,
  idsOf,
  insertNodes,
  isInside,
  moveNode,
  type Part,
  partsOf,
  removeParts,
  replaceMaster,
  replaceNode,
  replaceSection,
  withinOf,
} from "./tree.ts"

/**
 * Edits of a form by the ids of its parts (ADR-0238), for a program that changes a few things without
 * sending the whole form back. They ask for nothing a person cannot do on the screen.
 */

const PartId = Schema.String.check(Schema.isMaxLength(80)).annotate({
  description:
    "Simple form: form, paper, look, logo, title, head, lines, amounts, note, terms, facts.<field>, " +
    "columns.<field>, or closing.<n>. Advanced form: form, or the id of a section, master page, " +
    "node, or table column.",
})

const PlaceInOrder = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })).annotate({
  description: "The place among its siblings; 1 is the first. Left out, it is the last.",
})

export const FormEdit = Schema.Union([
  Schema.Struct({
    edit: Schema.Literal("change"),
    id: PartId,
    values: Schema.Record(Schema.String, Schema.Json).annotate({
      description:
        "A JSON Merge Patch (RFC 7386): objects merge, lists are replaced whole, and null takes an " +
        "optional value away.",
    }),
  }).annotate({ description: "Changes some values of one part." }),
  Schema.Struct({
    edit: Schema.Literal("move"),
    id: PartId,
    into: Schema.optionalKey(PartId),
    place: Schema.optionalKey(PlaceInOrder),
  }).annotate({
    description:
      "Moves a fact, a column, or a closing part of a simple form in its list; or a node of an " +
      "advanced form, also into another group, section, or master page.",
  }),
  Schema.Struct({
    edit: Schema.Literal("insert"),
    into: PartId,
    place: Schema.optionalKey(PlaceInOrder),
    node: TemplateNode,
  }).annotate({ description: "Advanced form only: puts a new node in a container." }),
  Schema.Struct({ edit: Schema.Literal("remove"), id: PartId }).annotate({
    description: "Takes away a node of an advanced form, or a closing part of a simple one.",
  }),
])

export type FormEdit = typeof FormEdit.Type

type EditOf<Kind extends FormEdit["edit"]> = Extract<FormEdit, { readonly edit: Kind }>

export const editRefusals = [
  /** No part has this id. */
  "unknown_part",
  /** The value would not be a form any more; the detail says where. */
  "malformed",
  /** The id, the kind, the level, or the document type of a part never changes. */
  "fixed",
  /** The part cannot stand there, or this level has no such edit. */
  "placement",
  "duplicate_id",
] as const

export interface EditRefusal {
  readonly kind: (typeof editRefusals)[number]
  readonly node: string
  readonly detail: string
}

type Outcome<Draft> = Result.Result<Draft, EditRefusal>

const refuse = (kind: EditRefusal["kind"], node: string, detail: string) =>
  Result.fail({ kind, node, detail })

const JsonObject = Schema.Record(Schema.String, Schema.Json)

type JsonObject = typeof JsonObject.Type

/** A part as plain JSON, which is all a template and a simple form hold. */
const jsonOf = Schema.decodeUnknownSync(JsonObject)

const isObject = (value: Schema.Json | undefined): value is JsonObject =>
  Object(value) === value && !Array.isArray(value)

const merged = (target: JsonObject, patch: JsonObject): JsonObject => {
  const next = new Map<string, Schema.Json>(Object.entries(target))

  for (const [key, value] of Object.entries(patch)) {
    const now = next.get(key)

    if (value === null) next.delete(key)
    else next.set(key, isObject(value) ? merged(isObject(now) ? now : {}, value) : value)
  }

  return Object.fromEntries(next)
}

/** What never changes about a part: it would be another part. */
const identity = ["id", "kind", "field", "simple", "format", "contract"]

/** The part with the changed values, if that still is a part of its kind. */
const patched = <Value extends object>(
  schema: Schema.Decoder<Value>,
  part: Value,
  { id, values }: EditOf<"change">,
): Outcome<Value> => {
  const before = jsonOf(part)
  const next = merged(before, values)

  const fixed = identity.find(
    (key) =>
      key in values && key in before && JSON.stringify(before[key]) !== JSON.stringify(next[key]),
  )

  return fixed === undefined
    ? Schema.decodeUnknownResult(schema, { errors: "all" })(next).pipe(
        Result.mapError(({ message }): EditRefusal => ({
          kind: "malformed",
          node: id,
          detail: message,
        })),
      )
    : refuse("fixed", id, fixed)
}

const placeOf = (place: number | undefined, size: number) =>
  Math.min(size, place === undefined ? size : place - 1)

const changeSimple = (form: SimpleForm, edit: EditOf<"change">): Outcome<SimpleForm> => {
  const { id, values } = edit

  if (id === "form") return patched(SimpleForm, form, edit)
  const group = simpleGroups.find((name) => name === id)

  // The form is decoded whole, so a group and an item are checked in their place.
  if (group !== undefined)
    return patched(SimpleForm, form, { ...edit, values: { [group]: values } })
  const item = simpleItemAt(form, id)

  if (item === undefined) return refuse("unknown_part", id, "")
  const now = form[item.list][item.index]!

  const fixed = ["field", "kind"].find(
    (key) => item.list !== "closing" && key in values && key in now,
  )

  if (fixed !== undefined) return refuse("fixed", id, fixed)

  const items: ReadonlyArray<object> = form[item.list]

  return patched(
    SimpleForm,
    { ...form, [item.list]: items.with(item.index, merged(jsonOf(now), values)) },
    { ...edit, values: {} },
  )
}

const moveSimple = (form: SimpleForm, edit: EditOf<"move">): Outcome<SimpleForm> => {
  const item = simpleItemAt(form, edit.id)

  if (item === undefined) return refuse("unknown_part", edit.id, "")

  if (edit.into !== undefined && edit.into !== item.list) {
    return refuse("placement", edit.id, edit.into)
  }

  const items: ReadonlyArray<object> = form[item.list]
  const others = items.toSpliced(item.index, 1)

  return Result.succeed({
    ...form,
    [item.list]: others.toSpliced(placeOf(edit.place, others.length), 0, items[item.index]!),
  })
}

const removeSimple = (form: SimpleForm, { id }: EditOf<"remove">): Outcome<SimpleForm> => {
  const item = simpleItemAt(form, id)

  if (item === undefined) return refuse("unknown_part", id, "")

  // A fact and a column belong to the document type: they are hidden, not removed.
  return item.list === "closing"
    ? Result.succeed({ ...form, closing: form.closing.toSpliced(item.index, 1) })
    : refuse("placement", id, "shown")
}

const editSimple = (form: SimpleForm, edit: FormEdit): Outcome<SimpleForm> => {
  if (edit.edit === "change") return changeSimple(form, edit)

  if (edit.edit === "move") return moveSimple(form, edit)

  return edit.edit === "remove"
    ? removeSimple(form, edit)
    : refuse("placement", edit.into, "simple")
}

const changeColumn = (template: FormTemplate, edit: EditOf<"change">): Outcome<FormTemplate> => {
  for (const { value } of partsOf(template).values()) {
    if (!("columns" in value) || value.kind !== "table") continue
    const index = value.columns.findIndex(({ id }) => id === edit.id)

    if (index !== -1) {
      return patched(TableColumn, value.columns[index]!, edit).pipe(
        Result.map((column) =>
          replaceNode(template, { ...value, columns: value.columns.with(index, column) }),
        ),
      )
    }
  }

  return refuse("unknown_part", edit.id, "")
}

const changePart = (template: FormTemplate, part: Part, edit: EditOf<"change">) => {
  if (part.kind === "section") {
    return patched(Section, part.value, edit).pipe(
      Result.map((section) => replaceSection(template, section)),
    )
  }

  if (part.kind === "master") {
    return patched(MasterPage, part.value, edit).pipe(
      Result.map((master) => replaceMaster(template, master)),
    )
  }

  return patched(TemplateNode, part.value, edit).pipe(
    Result.map((node) => replaceNode(template, node)),
  )
}

const changeAdvanced = (template: FormTemplate, edit: EditOf<"change">): Outcome<FormTemplate> => {
  if (edit.id === "form") return patched(FormTemplate, template, edit)
  const part = partsOf(template).get(edit.id)

  return part === undefined ? changeColumn(template, edit) : changePart(template, part, edit)
}

const moveAdvanced = (template: FormTemplate, edit: EditOf<"move">): Outcome<FormTemplate> => {
  const parts = partsOf(template)
  const part = parts.get(edit.id)

  if (part === undefined) return refuse("unknown_part", edit.id, "")

  if (part.kind !== "node") return refuse("placement", edit.id, part.kind)
  const into = edit.into ?? part.parent!
  const within = withinOf(parts, into)

  if (within === undefined) return refuse("unknown_part", into, "")

  if (!canStand(part.value, within) || isInside(parts, into, edit.id)) {
    return refuse("placement", edit.id, into)
  }

  const others = [...parts.values()].filter(
    ({ id, kind, parent }) => kind === "node" && parent === into && id !== edit.id,
  ).length

  const place = placeOf(edit.place, others)
  // A move counts places with the node still where it was.
  const passed = part.parent === into && part.index < place ? 1 : 0

  return Result.succeed(moveNode(template, edit.id, { container: into, index: place + passed }))
}

const subtreeIds = (node: TemplateNode): ReadonlyArray<string> => {
  if (node.kind === "group") return [node.id, ...node.children.flatMap(subtreeIds)]

  return node.kind === "table" ? [node.id, ...node.columns.map(({ id }) => id)] : [node.id]
}

const insertAdvanced = (template: FormTemplate, edit: EditOf<"insert">): Outcome<FormTemplate> => {
  const { into, node } = edit
  const parts = partsOf(template)
  const within = withinOf(parts, into)

  if (within === undefined) return refuse("unknown_part", into, "")

  if (!canStand(node, within)) return refuse("placement", node.id, into)
  const taken = idsOf(template)
  const twice = subtreeIds(node).find((id) => taken.has(id))

  if (twice !== undefined) return refuse("duplicate_id", twice, "")

  const size = [...parts.values()].filter(
    ({ kind, parent }) => kind === "node" && parent === into,
  ).length

  return Result.succeed(
    insertNodes(template, { container: into, index: placeOf(edit.place, size) }, [node]),
  )
}

const removeAdvanced = (template: FormTemplate, { id }: EditOf<"remove">) => {
  if (!partsOf(template).has(id)) return refuse("unknown_part", id, "")
  const next = removeParts(template, new Set([id]))

  // The last section stays, because a form without a page prints nothing.
  return partsOf(next).has(id) ? refuse("placement", id, "last_section") : Result.succeed(next)
}

const editAdvanced = (template: FormTemplate, edit: FormEdit): Outcome<FormTemplate> => {
  if (edit.edit === "change") return changeAdvanced(template, edit)

  if (edit.edit === "move") return moveAdvanced(template, edit)

  return edit.edit === "insert" ? insertAdvanced(template, edit) : removeAdvanced(template, edit)
}

/** Applies every edit in order, or none: the first one refused says which part it is about. */
export const applyEdits = (
  draft: FormDraft,
  edits: ReadonlyArray<FormEdit>,
): Outcome<FormDraft> => {
  let next: Outcome<FormDraft> = Result.succeed(draft)

  for (const edit of edits) {
    next = Result.flatMap(next, (now): Outcome<FormDraft> =>
      isSimple(now) ? editSimple(now, edit) : editAdvanced(now, edit),
    )
  }

  return next
}
