import { and, asc, eq, isNull, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { branches, partyIdentifiers, registeredPlaces } from "../../../../db/schema/party.ts"
import {
  CalendarDate,
  Database,
  type DatabaseFailure,
  isDatabaseConstraint,
  TrimmedText,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { PartyCapabilities } from "./capabilities.ts"
import {
  BranchNotFound,
  PartyNotFound,
  RegisteredPlaceInvalid,
  RegisteredPlaceNotFound,
  RegisteredPlaceNumberTaken,
} from "./errors.ts"
import { IdentifierSchemes } from "./identifier-schemes.ts"

const Scope = { principal: Principal, tenantId: Uuid }

/**
 * A place of business and the number an authority gave it, for our own places and those of a customer
 * or supplier (ADR-0205). The party's own taxpayer number is an identifier of the party.
 */
export const RegisteredPlace = Schema.Struct({
  id: Uuid,
  partyId: Uuid,
  scheme: Schema.String,
  value: Schema.String,
  name: Schema.String,
  validFrom: CalendarDate,
  /** The last day the number was valid; null while it is. */
  validUntil: Schema.NullOr(CalendarDate),
  /** Our branches that work from this place. */
  branchIds: Schema.Array(Uuid),
})

export type RegisteredPlace = Schema.Schema.Type<typeof RegisteredPlace>

export const ListRegisteredPlacesInput = Schema.Struct({ ...Scope, partyId: Uuid })

export const AddRegisteredPlaceInput = Schema.Struct({
  ...Scope,
  partyId: Uuid,
  scheme: TrimmedText(40),
  value: TrimmedText(120),
  name: TrimmedText(120),
  validFrom: CalendarDate,
})

export const EndRegisteredPlaceInput = Schema.Struct({
  ...Scope,
  placeId: Uuid,
  validUntil: CalendarDate,
})

/** Null takes the branch off its place. */
export const SetBranchPlaceInput = Schema.Struct({
  ...Scope,
  branchId: Uuid,
  placeId: Schema.NullOr(Uuid),
})

type PlaceFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface RegisteredPlaceService {
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListRegisteredPlacesInput>,
  ) => Effect.Effect<ReadonlyArray<RegisteredPlace>, PlaceFailure>
  readonly add: (
    input: Schema.Codec.Encoded<typeof AddRegisteredPlaceInput>,
  ) => Effect.Effect<
    RegisteredPlace,
    PlaceFailure | PartyNotFound | RegisteredPlaceInvalid | RegisteredPlaceNumberTaken
  >
  readonly end: (
    input: Schema.Codec.Encoded<typeof EndRegisteredPlaceInput>,
  ) => Effect.Effect<
    RegisteredPlace,
    PlaceFailure | RegisteredPlaceInvalid | RegisteredPlaceNotFound
  >
  readonly setBranchPlace: (
    input: Schema.Codec.Encoded<typeof SetBranchPlaceInput>,
  ) => Effect.Effect<void, PlaceFailure | BranchNotFound | RegisteredPlaceNotFound>
}

export const RegisteredPlaceService = Context.Service<RegisteredPlaceService>(
  "tumaata/RegisteredPlaceService",
)

const selection = {
  id: registeredPlaces.id,
  partyId: registeredPlaces.partyId,
  scheme: registeredPlaces.scheme,
  value: registeredPlaces.value,
  name: registeredPlaces.name,
  validFrom: registeredPlaces.validFrom,
  validUntil: registeredPlaces.validUntil,
}

export const makeRegisteredPlaceService = Effect.gen(function* () {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)
  const schemes = yield* Effect.serviceOption(IdentifierSchemes)

  const placesOf = (tenantId: string, condition: ReturnType<typeof eq>) =>
    database.query(
      (db) =>
        db
          .select({
            ...selection,
            branchIds: sql<string[]>`array(select ${branches.id} from ${branches}
              where ${branches.tenantId} = ${registeredPlaces.tenantId}
                and ${branches.placeId} = ${registeredPlaces.id}
              order by ${branches.id})`,
          })
          .from(registeredPlaces)
          .where(and(eq(registeredPlaces.tenantId, tenantId), condition))
          .orderBy(asc(registeredPlaces.validFrom), asc(registeredPlaces.id)),
      "party.registered_place.read",
    )

  const place = Effect.fnUntraced(function* (tenantId: string, placeId: string) {
    const [found] = yield* placesOf(tenantId, eq(registeredPlaces.id, placeId))

    return found ?? (yield* Effect.fail(new RegisteredPlaceNotFound({ tenantId, placeId })))
  })

  const list = Effect.fn("RegisteredPlaceService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListRegisteredPlacesInput>,
  ) {
    const { tenantId, partyId } = yield* authorized(
      ListRegisteredPlacesInput,
      PartyCapabilities.partyRead,
    )(input)

    return yield* placesOf(tenantId, eq(registeredPlaces.partyId, partyId))
  })

  /** What the localization says about the number, given the numbers the party itself has. */
  const rejection = Effect.fnUntraced(function* (
    tenantId: string,
    partyId: string,
    scheme: string,
    value: string,
  ) {
    if (Option.isNone(schemes)) return undefined

    const ownerIdentifiers = yield* database.query(
      (db) =>
        db
          .select({ scheme: partyIdentifiers.scheme, value: partyIdentifiers.value })
          .from(partyIdentifiers)
          .where(
            and(eq(partyIdentifiers.tenantId, tenantId), eq(partyIdentifiers.partyId, partyId)),
          ),
      "party.registered_place.owner_identifiers",
    )

    return schemes.value.placeRejection({ scheme, value, ownerIdentifiers })
  })

  const add = Effect.fn("RegisteredPlaceService.add")(function* (
    input: Schema.Codec.Encoded<typeof AddRegisteredPlaceInput>,
  ) {
    const { principal, tenantId, partyId, value, name, validFrom, ...given } = yield* authorized(
      AddRegisteredPlaceInput,
      PartyCapabilities.partyIdentifierAttach,
    )(input)

    const scheme = given.scheme.toUpperCase()
    const reason = yield* rejection(tenantId, partyId, scheme, value)

    if (reason !== undefined)
      return yield* Effect.fail(new RegisteredPlaceInvalid({ tenantId, reason }))

    const [added] = yield* database
      .query(
        (db) =>
          db
            .insert(registeredPlaces)
            .values({
              tenantId,
              partyId,
              scheme,
              value,
              name,
              validFrom,
              recordedBy: principal.userAccountId,
            })
            .returning(selection),
        "party.registered_place.add",
      )
      .pipe(
        Effect.mapError((error) => {
          if (isDatabaseConstraint(error, "registered_places_party_fkey", "23503"))
            return new PartyNotFound({ tenantId, partyId })

          return isDatabaseConstraint(error, "registered_places_number_key")
            ? new RegisteredPlaceNumberTaken({ tenantId, scheme, value })
            : error
        }),
      )

    return { ...added!, branchIds: [] }
  })

  const end = Effect.fn("RegisteredPlaceService.end")(function* (
    input: Schema.Codec.Encoded<typeof EndRegisteredPlaceInput>,
  ) {
    const { principal, tenantId, placeId, validUntil } = yield* authorized(
      EndRegisteredPlaceInput,
      PartyCapabilities.partyIdentifierAttach,
    )(input)

    const found = yield* place(tenantId, placeId)
    const invalid = (reason: string) => new RegisteredPlaceInvalid({ tenantId, reason })

    if (validUntil < found.validFrom)
      return yield* Effect.fail(invalid("A place cannot end before it started"))

    const [ended] = yield* database.query(
      (db) =>
        db
          .update(registeredPlaces)
          .set({ validUntil, endedBy: principal.userAccountId, endedAt: new Date() })
          .where(
            and(
              eq(registeredPlaces.tenantId, tenantId),
              eq(registeredPlaces.id, placeId),
              isNull(registeredPlaces.validUntil),
            ),
          )
          .returning({ id: registeredPlaces.id }),
      "party.registered_place.end",
    )

    const now = yield* place(tenantId, placeId)

    // A repeated request finds its own end; another end is not a correction of this one.
    return ended === undefined && now.validUntil !== validUntil
      ? yield* Effect.fail(invalid("The place already ended on another day"))
      : now
  })

  const setBranchPlace = Effect.fn("RegisteredPlaceService.setBranchPlace")(function* (
    input: Schema.Codec.Encoded<typeof SetBranchPlaceInput>,
  ) {
    const { tenantId, branchId, placeId } = yield* authorized(
      SetBranchPlaceInput,
      PartyCapabilities.legalEntityConfigure,
    )(input)

    const [changed] = yield* database
      .query(
        (db) =>
          db
            .update(branches)
            .set({ placeId, updatedAt: new Date() })
            .where(and(eq(branches.tenantId, tenantId), eq(branches.id, branchId)))
            .returning({ id: branches.id }),
        "party.branch.place.set",
      )
      .pipe(
        Effect.mapError((error) =>
          // Also raised by the trigger when the place is another party's.
          placeId !== null && isDatabaseConstraint(error, "branches_place_fkey", "23503")
            ? new RegisteredPlaceNotFound({ tenantId, placeId })
            : error,
        ),
      )

    if (changed === undefined) return yield* Effect.fail(new BranchNotFound({ tenantId, branchId }))
  })

  return { list, add, end, setBranchPlace } satisfies RegisteredPlaceService
})

export const RegisteredPlacesLive = Layer.effect(RegisteredPlaceService, makeRegisteredPlaceService)
