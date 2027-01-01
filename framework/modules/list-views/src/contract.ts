import * as Schema from "effect/Schema"

import { ListCondition, ListFieldKey } from "../../list-filters/mod.ts"

const Uuid = Schema.String.check(Schema.isUUID())

/** The views above a list, each with its count; the others are in the menu (ADR-0288). */
export const maxPinnedViews = 4

/** The most views of one list that one person keeps, and that the company keeps. */
export const maxListViews = 100

/** A saved view has a UUID, and one of Tumaata a short name such as `overdue`. */
export const ListViewId = Schema.Union([
  Uuid,
  Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,39}$/)),
])

const Columns = Schema.Array(ListFieldKey).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(40),
  Schema.isUnique(),
)

/** A view that the owner of a list declares; the screen names it in the reader's language. */
export interface BuiltInListView {
  readonly id: string
  readonly conditions: ReadonlyArray<ListCondition>
}

/** A condition that no longer works for this reader, and what the list takes instead. */
export const ListViewProblem = Schema.Struct({
  field: Schema.String,
  wrong: Schema.Literals(["field", "operator", "value"]),
  allowed: Schema.Array(Schema.String),
})

export const ListView = Schema.Struct({
  id: ListViewId,
  origin: Schema.Literals(["tumaata", "company", "own"]),
  /** Null for a view of Tumaata. */
  name: Schema.NullOr(Schema.String),
  /** Set when the company shows it to the people with one role. */
  roleId: Schema.NullOr(Uuid),
  conditions: Schema.Array(ListCondition),
  /** Null for the columns of the list itself. */
  columns: Schema.NullOr(Schema.Array(ListFieldKey)),
  /** The reader may change it and remove it. */
  editable: Schema.Boolean,
  /** Not empty: the view shows no rows until these conditions are taken out. */
  problems: Schema.Array(ListViewProblem),
})

export type ListView = Schema.Schema.Type<typeof ListView>

export const ListViews = Schema.Struct({
  views: Schema.Array(ListView),
  /** Views above the list, in their order. */
  pinned: Schema.Array(ListViewId),
  /** Every column that the list can show. */
  available: Schema.Array(ListFieldKey),
  /** What this person chose for a view without columns of its own; null for those of the list itself. */
  columns: Schema.NullOr(Schema.Array(ListFieldKey)),
})

export type ListViews = Schema.Schema.Type<typeof ListViews>

export const SaveListViewPayload = Schema.Struct({
  /** The conditions are checked as this legal entity's list takes them. */
  legalEntityId: Uuid,
  audience: Schema.Literals(["own", "company"]),
  /** Only for a view of the company. */
  roleId: Schema.optionalKey(Uuid),
  name: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(60)),
  conditions: Schema.Array(ListCondition).check(Schema.isMaxLength(10)),
  columns: Schema.optionalKey(Columns),
}).check(
  Schema.makeFilter(({ audience, roleId }) => audience === "company" || roleId === undefined, {
    expected: "a role only on a view of the company",
  }),
)

export const PinListViewsPayload = Schema.Struct({
  viewIds: Schema.Array(ListViewId).check(Schema.isMaxLength(maxPinnedViews), Schema.isUnique()),
})

/** Null takes the columns of the list itself again. */
export const ChooseColumnsPayload = Schema.Struct({ columns: Schema.NullOr(Columns) })

/** A list by the document type that it shows, for example `billing.supplier_bill`. */
export const ListName = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]{0,39}(\.[a-z][a-z0-9_]{0,39})+$/),
)
