import { and, count, eq, inArray, isNull, or, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { listViewPins, listViews } from "../../../../db/schema/list-views.ts"
import { Database, isDatabaseConstraint } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import {
  AuthorizationService,
  type CapabilityType,
  legalEntityCommand,
  reachingCommand,
  requireRole,
  rolesOf,
} from "../../authorization/mod.ts"
import {
  ListCondition,
  ListConditionRefused,
  type ListFailure,
  type ListFieldDescription,
  refusalsOf,
} from "../../list-filters/mod.ts"
import {
  type BuiltInListView,
  ChooseColumnsPayload,
  type ListView,
  maxListViews,
  maxPinnedViews,
  PinListViewsPayload,
  SaveListViewPayload,
} from "./contract.ts"
import { ListViewNameTaken, ListViewNotFound, TooManyListViews } from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())
const Scoped = { principal: Principal, tenantId: Uuid }

const ReadInput = Schema.Struct({ ...Scoped, legalEntityId: Uuid })

const SaveInput = Schema.Struct({
  ...Scoped,
  legalEntityId: Uuid,
  viewId: Uuid,
  view: SaveListViewPayload,
})

const RemoveInput = Schema.Struct({ ...Scoped, viewId: Uuid })
const PinInput = Schema.Struct({ ...Scoped, ...PinListViewsPayload.fields })
const ColumnsInput = Schema.Struct({ ...Scoped, ...ChooseColumnsPayload.fields })

const storedConditions = Schema.decodeUnknownEffect(Schema.Array(ListCondition))

type Reader = Schema.Schema.Type<typeof ReadInput>

/** What the owner of a list declares about its views. */
export interface ListViewOwner {
  /** The document type that the list shows, for example `billing.supplier_bill`. */
  readonly list: string
  /** Gates the views, as it gates the list: a view grants no right. */
  readonly read: CapabilityType
  /** Gates changing the views of the company (deny by default). */
  readonly configure: CapabilityType
  /** The columns that the list can show. */
  readonly columns: ReadonlyArray<string>
  /** The views of Tumaata, in their order. The first four stand above the list until the reader pins others. */
  readonly builtIn: ReadonlyArray<BuiltInListView>
  /** What this reader can filter the list by. */
  readonly fields: (
    reader: Reader,
  ) => Effect.Effect<ReadonlyArray<ListFieldDescription>, ListFailure>
}

/** What a list can do with its views. */
export type OwnerListViews = Effect.Success<ReturnType<typeof makeOwnerListViews>>

/** The views of one list: the owner's authorization and fields around names and conditions (ADR-0288). */
export const makeOwnerListViews = (options: ListViewOwner) =>
  Effect.gen(function* () {
    const database = yield* Database
    const authorization = yield* AuthorizationService
    const readsEntity = legalEntityCommand(authorization)
    const reaching = reachingCommand(authorization)
    const { list, columns } = options

    const mayConfigure = ({ principal, tenantId }: Pick<Reader, "principal" | "tenantId">) =>
      authorization.authorize({ principal, tenantId, capability: options.configure })

    const ofList = (tenantId: string) =>
      and(eq(listViews.tenantId, tenantId), eq(listViews.list, list))

    const problemsOf = (
      tenantId: string,
      fields: ReadonlyArray<ListFieldDescription>,
      conditions: ReadonlyArray<ListCondition>,
    ) =>
      refusalsOf(tenantId, fields, conditions).map(({ field, wrong, allowed }) => ({
        field,
        wrong,
        allowed,
      }))

    /** The person's own views and those of the company that are meant for this person. */
    const savedFor = Effect.fnUntraced(function* (reader: Reader, configures: boolean) {
      const { tenantId, principal } = reader
      const { userAccountId } = principal
      const held = configures ? [] : yield* rolesOf(database, tenantId, userAccountId)

      return yield* database.query(
        (db) =>
          db
            .select()
            .from(listViews)
            .where(
              and(
                ofList(tenantId),
                or(
                  eq(listViews.ownerId, userAccountId),
                  and(
                    isNull(listViews.ownerId),
                    configures
                      ? undefined
                      : or(isNull(listViews.roleId), inArray(listViews.roleId, [...held])),
                  ),
                ),
              ),
            )
            .orderBy(sql`${listViews.ownerId} is not null`, sql`lower(${listViews.name})`),
        "list_views.read",
      )
    })

    /** What the person chose for this list, if anything. */
    const choiceOf = Effect.fnUntraced(function* ({ tenantId, principal }: Reader) {
      const [chosen] = yield* database.query(
        (db) =>
          db
            .select({ viewIds: listViewPins.viewIds, columns: listViewPins.columns })
            .from(listViewPins)
            .where(
              and(
                eq(listViewPins.tenantId, tenantId),
                eq(listViewPins.userAccountId, principal.userAccountId),
                eq(listViewPins.list, list),
              ),
            ),
        "list_views.choice",
      )

      return chosen
    })

    const choose = (
      { principal, tenantId }: Pick<Reader, "principal" | "tenantId">,
      choice: Partial<Pick<typeof listViewPins.$inferInsert, "viewIds" | "columns">>,
    ) =>
      database.query(
        (db) =>
          db
            .insert(listViewPins)
            .values({ tenantId, userAccountId: principal.userAccountId, list, ...choice })
            .onConflictDoUpdate({
              target: [listViewPins.tenantId, listViewPins.userAccountId, listViewPins.list],
              set: { ...choice, updatedAt: sql`now()` },
            }),
        "list_views.choose",
      )

    /** What was pinned, without the views that are gone; the first ones of Tumaata until then. */
    const pinnedOf = (
      viewIds: ReadonlyArray<string> | null | undefined,
      visible: ReadonlyArray<ListView>,
    ) => {
      const ids = new Set(visible.map(({ id }) => id))

      return (
        viewIds?.filter((id) => ids.has(id)) ??
        options.builtIn.slice(0, maxPinnedViews).map(({ id }) => id)
      )
    }

    /** A column that is gone changes no rows, so it is only left out. */
    const shownOf = (chosen: ReadonlyArray<string> | null | undefined) => {
      const shown = chosen?.filter((column) => columns.includes(column)) ?? []

      return shown.length === 0 ? null : shown
    }

    const requireColumns = (tenantId: string, asked: ReadonlyArray<string>) => {
      const unknown = asked.find((column) => !columns.includes(column))

      return unknown === undefined
        ? Effect.void
        : Effect.fail(
            new ListConditionRefused({
              tenantId,
              field: unknown,
              wrong: "field",
              allowed: columns,
            }),
          )
    }

    /** Takes a view that the caller may change: their own, or one of the company with its capability. */
    const requireOwn = Effect.fnUntraced(function* (
      scope: Pick<Reader, "principal" | "tenantId">,
      viewId: string,
    ) {
      const { tenantId, principal } = scope

      const [stored] = yield* database.query(
        (db) =>
          db
            .select({ ownerId: listViews.ownerId })
            .from(listViews)
            .where(and(ofList(tenantId), eq(listViews.id, viewId))),
        "list_views.owner",
      )

      if (
        stored === undefined ||
        (stored.ownerId ?? principal.userAccountId) !== principal.userAccountId
      ) {
        return yield* Effect.fail(new ListViewNotFound({ tenantId, viewId }))
      }

      if (stored.ownerId === null) yield* mayConfigure(scope)
    })

    /** Only what the list has for this reader can be saved. */
    const requireUsable = Effect.fnUntraced(function* (
      tenantId: string,
      { conditions, columns: asked = [] }: Schema.Schema.Type<typeof SaveListViewPayload>,
      fields: ReadonlyArray<ListFieldDescription>,
    ) {
      const [refused] = refusalsOf(tenantId, fields, conditions)

      if (refused !== undefined) return yield* Effect.fail(refused)

      yield* requireColumns(tenantId, asked)
    })

    const requireRoom = Effect.fnUntraced(function* (
      tenantId: string,
      viewId: string,
      ownerId: string | null,
    ) {
      const [kept] = yield* database.query(
        (db) =>
          db
            .select({ views: count() })
            .from(listViews)
            .where(
              and(
                ofList(tenantId),
                ownerId === null ? isNull(listViews.ownerId) : eq(listViews.ownerId, ownerId),
                sql`${listViews.id} <> ${viewId}`,
              ),
            ),
        "list_views.count",
      )

      if (kept!.views >= maxListViews) {
        return yield* Effect.fail(new TooManyListViews({ tenantId, maximum: maxListViews }))
      }
    })

    return {
      list: Effect.fn("OwnerListViews.list")(function* (
        input: Schema.Codec.Encoded<typeof ReadInput>,
      ) {
        const reader = yield* readsEntity(ReadInput, options.read)(input)
        const { tenantId } = reader
        const fields = yield* options.fields(reader)

        const configures = yield* mayConfigure(reader).pipe(
          Effect.as(true),
          Effect.catchTag("AuthorizationDenied", () => Effect.succeed(false)),
        )

        const saved = yield* savedFor(reader, configures)

        const kept = yield* Effect.forEach(saved, (view) =>
          Effect.map(storedConditions(view.conditions), (conditions): ListView => ({
            id: view.id,
            origin: view.ownerId === null ? "company" : "own",
            name: view.name,
            roleId: view.roleId,
            conditions,
            columns: shownOf(view.columns),
            editable: view.ownerId !== null || configures,
            problems: problemsOf(tenantId, fields, conditions),
          })),
        )

        const builtIn = options.builtIn.map(({ id, conditions }): ListView => ({
          id,
          origin: "tumaata",
          name: null,
          roleId: null,
          conditions,
          columns: null,
          editable: false,
          problems: problemsOf(tenantId, fields, conditions),
        }))

        const views = [...builtIn, ...kept]

        const chosen = yield* choiceOf(reader)

        return {
          views,
          pinned: pinnedOf(chosen?.viewIds, views),
          available: columns,
          columns: shownOf(chosen?.columns),
        }
      }),
      /** Saves a view under an id that the caller chose, so a repeated request saves it once. */
      save: Effect.fn("OwnerListViews.save")(function* (
        input: Schema.Codec.Encoded<typeof SaveInput>,
      ) {
        const reader = yield* readsEntity(SaveInput, options.read)(input)
        const { principal, tenantId, viewId, view } = reader
        const roleId = view.roleId ?? null
        const ownerId = view.audience === "own" ? principal.userAccountId : null

        if (ownerId === null) yield* mayConfigure(reader)

        if (roleId !== null) yield* requireRole(database, tenantId, roleId)

        yield* requireUsable(tenantId, view, yield* options.fields(reader))
        yield* requireRoom(tenantId, viewId, ownerId)

        const kept = {
          name: view.name.trim(),
          roleId,
          conditions: view.conditions,
          columns: view.columns ?? null,
          changedBy: principal.userAccountId,
        }

        const stored = yield* database
          .query(
            (db) =>
              db
                .insert(listViews)
                .values({ id: viewId, tenantId, list, ownerId, ...kept })
                .onConflictDoUpdate({
                  target: [listViews.tenantId, listViews.id],
                  set: { ...kept, updatedAt: sql`now()` },
                  setWhere: and(
                    eq(listViews.list, list),
                    sql`${listViews.ownerId} is not distinct from ${ownerId}`,
                  ),
                })
                .returning({ id: listViews.id }),
            "list_views.save",
          )
          .pipe(
            Effect.catchIf(
              (error) => isDatabaseConstraint(error, "list_views_name_key"),
              () => Effect.fail(new ListViewNameTaken({ tenantId, name: kept.name })),
            ),
          )

        // The id belongs to a view of another list or of somebody else.
        if (stored.length === 0)
          return yield* Effect.fail(new ListViewNotFound({ tenantId, viewId }))

        return {
          id: viewId,
          origin: view.audience,
          name: kept.name,
          roleId,
          conditions: kept.conditions,
          columns: kept.columns,
          editable: true,
          problems: [],
        } satisfies ListView
      }),
      remove: Effect.fn("OwnerListViews.remove")(function* (
        input: Schema.Codec.Encoded<typeof RemoveInput>,
      ) {
        const { decoded } = yield* reaching(RemoveInput, options.read)(input)
        const { tenantId, viewId } = decoded
        yield* requireOwn(decoded, viewId)

        yield* database.query(
          (db) => db.delete(listViews).where(and(ofList(tenantId), eq(listViews.id, viewId))),
          "list_views.remove",
        )
      }),
      /** The caller's own choice of what stands above the list; an empty one takes everything away. */
      pin: Effect.fn("OwnerListViews.pin")(function* (
        input: Schema.Codec.Encoded<typeof PinInput>,
      ) {
        const { decoded } = yield* reaching(PinInput, options.read)(input)
        yield* choose(decoded, { viewIds: decoded.viewIds })
      }),
      /** The caller's own columns, for the list and for every view that names none. */
      chooseColumns: Effect.fn("OwnerListViews.chooseColumns")(function* (
        input: Schema.Codec.Encoded<typeof ColumnsInput>,
      ) {
        const { decoded } = yield* reaching(ColumnsInput, options.read)(input)
        yield* requireColumns(decoded.tenantId, decoded.columns ?? [])
        yield* choose(decoded, { columns: decoded.columns })
      }),
    }
  })
