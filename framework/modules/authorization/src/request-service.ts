import { and, asc, desc, eq, isNull, type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { accessRequests, roles } from "../../../../db/schema/authorization.ts"
import { Database, isDatabaseConstraint } from "../../../foundation/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { lockAccess } from "./duty-conflicts.ts"
import { AccessRequestNotFound, AccessRequestRefused } from "./errors.ts"
import { requireActiveMember, requireNotPast } from "./recipients.ts"
import {
  type AccessRequest,
  AccessRequestInput,
  AccessRequestScopeInput,
  AccessRequestService,
  AskAccessInput,
  DeclineAccessRequestInput,
  GrantAccessRequestInput,
} from "./request-contract.ts"
import { MemberManagers } from "./review-contract.ts"
import { makeRoleGrants } from "./role-grants.ts"
import { scopedCommand } from "./scoped-command.ts"

type Row = {
  readonly request: typeof accessRequests.$inferSelect
  readonly roleName: string
}

const toRequest = ({ request, roleName }: Row): AccessRequest => ({
  id: request.id,
  roleId: request.roleId,
  roleName,
  userAccountId: request.userAccountId,
  legalEntityId: request.legalEntityId,
  warehouseId: request.warehouseId,
  validTo: request.validTo,
  reason: request.reason,
  askedAt: request.createdAt.toISOString(),
  outcome:
    request.answer === null
      ? null
      : {
          answer: request.answer,
          note: request.note,
          by: request.answeredBy!,
          at: request.answeredAt!.toISOString(),
          grantId: request.grantId,
        },
})

type Refusal = AccessRequestRefused["reason"]

type Outcome = {
  readonly answer: NonNullable<Row["request"]["answer"]>
  readonly note: string | null
  readonly answeredBy: string
  readonly grantId?: string
}

export const makeAccessRequestService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const managers = yield* MemberManagers
  const grants = yield* makeRoleGrants
  const authorized = scopedCommand(authorization)

  const refuse = (tenantId: string, reason: Refusal) =>
    Effect.fail(new AccessRequestRefused({ tenantId, reason }))

  const read = (filter: SQL | undefined, order: SQL) =>
    database
      .query(
        (db) =>
          db
            .select({ request: accessRequests, roleName: roles.name })
            .from(accessRequests)
            .innerJoin(
              roles,
              and(eq(roles.tenantId, accessRequests.tenantId), eq(roles.id, accessRequests.roleId)),
            )
            .where(filter)
            .orderBy(order)
            .limit(200),
        "authorization.access_request.list",
      )
      .pipe(Effect.map((rows) => rows.map(toRequest)))

  const thisRequest = (tenantId: string, requestId: string) =>
    and(eq(accessRequests.tenantId, tenantId), eq(accessRequests.id, requestId))

  /** Lets any active member through: asking needs no capability, or nobody new could ask. */
  const asMember =
    <T extends typeof AccessRequestScopeInput.Type>(schema: Schema.Decoder<T>) =>
    (input: Schema.Codec.Encoded<typeof schema>) =>
      Schema.decodeUnknownEffect(schema)(input).pipe(
        Effect.tap(({ principal, tenantId }) =>
          requireActiveMember(authorization, tenantId, principal.userAccountId),
        ),
      )

  const listRoles = Effect.fn("AccessRequestService.roles")(function* (
    input: Schema.Codec.Encoded<typeof AccessRequestScopeInput>,
  ) {
    const { tenantId } = yield* asMember(AccessRequestScopeInput)(input)

    return yield* database.query(
      (db) =>
        db
          .select({ id: roles.id, name: roles.name })
          .from(roles)
          .where(and(eq(roles.tenantId, tenantId), isNull(roles.removedAt)))
          .orderBy(asc(roles.name)),
      "authorization.access_request.roles",
    )
  })

  const ask = Effect.fn("AccessRequestService.ask")(function* (
    input: Schema.Codec.Encoded<typeof AskAccessInput>,
  ) {
    const decoded = yield* asMember(AskAccessInput)(input)
    const { principal, tenantId, roleId, validTo, reason } = decoded
    const { userAccountId } = principal
    yield* requireNotPast(database, tenantId, validTo)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* grants.lockRole(decoded)
        const place = yield* grants.placeOf(decoded)
        yield* grants.requireNotGranted(decoded, { userAccountId, teamId: null, ...place })

        const [created] = yield* database
          .query(
            (db) =>
              db
                .insert(accessRequests)
                .values({
                  tenantId,
                  roleId,
                  userAccountId,
                  ...place,
                  validTo: validTo ?? null,
                  reason,
                })
                .returning({ id: accessRequests.id }),
            "authorization.access_request.ask",
          )
          .pipe(
            Effect.mapError((error) =>
              isDatabaseConstraint(error, "access_requests_waiting_key")
                ? new AccessRequestRefused({ tenantId, reason: "already_waiting" })
                : error,
            ),
          )

        return (yield* read(eq(accessRequests.id, created!.id), asc(accessRequests.id)))[0]!
      }),
      "authorization.access_request.ask.atomic",
    )
  })

  const mine = Effect.fn("AccessRequestService.mine")(function* (
    input: Schema.Codec.Encoded<typeof AccessRequestScopeInput>,
  ) {
    const { principal, tenantId } = yield* asMember(AccessRequestScopeInput)(input)

    return yield* read(
      and(
        eq(accessRequests.tenantId, tenantId),
        eq(accessRequests.userAccountId, principal.userAccountId),
      ),
      desc(accessRequests.id),
    )
  })

  const waiting = Effect.fn("AccessRequestService.waiting")(function* (
    input: Schema.Codec.Encoded<typeof AccessRequestScopeInput>,
  ) {
    const { tenantId } = yield* authorized(
      AccessRequestScopeInput,
      AuthorizationCapabilities.roleAssign,
    )(input)

    const found = yield* read(
      and(eq(accessRequests.tenantId, tenantId), isNull(accessRequests.answer)),
      asc(accessRequests.id),
    )

    const managerOf = yield* managers.managersIn(tenantId)

    return found.map((request) => ({
      ...request,
      managerId: managerOf.get(request.userAccountId) ?? null,
    }))
  })

  /** Locks a request that still waits; its answer and its withdrawal happen one after the other. */
  const lockWaiting = Effect.fnUntraced(function* (tenantId: string, requestId: string) {
    const [request] = yield* database.query(
      (db) =>
        db.select().from(accessRequests).where(thisRequest(tenantId, requestId)).for("update"),
      "authorization.access_request.lock",
    )

    if (request === undefined) {
      return yield* Effect.fail(new AccessRequestNotFound({ tenantId, requestId }))
    }

    return request.answer === null ? request : yield* refuse(tenantId, "already_answered")
  })

  const settle = Effect.fnUntraced(function* (
    tenantId: string,
    requestId: string,
    outcome: Outcome,
  ) {
    yield* database.query(
      (db) =>
        db
          .update(accessRequests)
          .set({ ...outcome, answeredAt: sql`now()` })
          .where(thisRequest(tenantId, requestId)),
      "authorization.access_request.settle",
    )

    return (yield* read(thisRequest(tenantId, requestId), asc(accessRequests.id)))[0]!
  })

  const withdraw = Effect.fn("AccessRequestService.withdraw")(function* (
    input: Schema.Codec.Encoded<typeof AccessRequestInput>,
  ) {
    const { principal, tenantId, requestId } = yield* asMember(AccessRequestInput)(input)
    const { userAccountId } = principal

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const request = yield* lockWaiting(tenantId, requestId)

        // Somebody else's request is not theirs to know about.
        if (request.userAccountId !== userAccountId) {
          return yield* Effect.fail(new AccessRequestNotFound({ tenantId, requestId }))
        }

        return yield* settle(tenantId, requestId, {
          answer: "withdrawn",
          note: null,
          answeredBy: userAccountId,
        })
      }),
      "authorization.access_request.withdraw.atomic",
    )
  })

  /** The request that somebody else than its person may answer now. */
  const requireAnswerable = Effect.fnUntraced(function* ({
    principal,
    tenantId,
    requestId,
  }: typeof AccessRequestInput.Type) {
    const request = yield* lockWaiting(tenantId, requestId)

    return request.userAccountId === principal.userAccountId
      ? yield* refuse(tenantId, "own_request")
      : request
  })

  /** The last day of the grant: as asked, or an earlier one that the answer names. */
  const lastDay = Effect.fnUntraced(function* (
    tenantId: string,
    asked: string | null,
    named: string | undefined,
  ) {
    if (named !== undefined && asked !== null && named > asked) {
      return yield* refuse(tenantId, "longer_than_asked")
    }

    const validTo = named ?? asked ?? undefined
    yield* requireNotPast(database, tenantId, validTo)

    return validTo === undefined ? {} : { validTo }
  })

  const grant = Effect.fn("AccessRequestService.grant")(function* (
    input: Schema.Codec.Encoded<typeof GrantAccessRequestInput>,
  ) {
    const decoded = yield* authorized(
      GrantAccessRequestInput,
      AuthorizationCapabilities.roleAssign,
    )(input)

    const { principal, tenantId, requestId, note = null } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // The same order as every other change of access: first the access, then the record.
        yield* lockAccess(database, tenantId)
        const request = yield* requireAnswerable(decoded)
        const { legalEntityId, warehouseId } = request

        const given = yield* grants.give({
          principal,
          tenantId,
          roleId: request.roleId,
          userAccountId: request.userAccountId,
          ...(yield* lastDay(tenantId, request.validTo, decoded.validTo)),
          ...placeInput(legalEntityId, warehouseId),
          reason: request.reason,
        })

        return yield* settle(tenantId, requestId, {
          answer: "granted",
          note,
          answeredBy: principal.userAccountId,
          grantId: given.id,
        })
      }),
      "authorization.access_request.grant.atomic",
    )
  })

  const decline = Effect.fn("AccessRequestService.decline")(function* (
    input: Schema.Codec.Encoded<typeof DeclineAccessRequestInput>,
  ) {
    const decoded = yield* authorized(
      DeclineAccessRequestInput,
      AuthorizationCapabilities.roleAssign,
    )(input)

    const { principal, tenantId, requestId, note } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* requireAnswerable(decoded)

        return yield* settle(tenantId, requestId, {
          answer: "declined",
          note,
          answeredBy: principal.userAccountId,
        })
      }),
      "authorization.access_request.decline.atomic",
    )
  })

  return {
    roles: listRoles,
    ask,
    mine,
    withdraw,
    waiting,
    grant,
    decline,
  } satisfies AccessRequestService
})

/** A grant names a warehouse or a legal entity, never both. */
const placeInput = (legalEntityId: string | null, warehouseId: string | null) => {
  if (warehouseId !== null) return { warehouseId }

  return legalEntityId === null ? {} : { legalEntityId }
}

export const AccessRequestsLive = Layer.effect(AccessRequestService, makeAccessRequestService)
