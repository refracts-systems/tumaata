import { and, asc, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import {
  emergencyAccounts,
  emergencySignIns,
  emergencyWindows,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import { Database, isDatabaseConstraint } from "../../../foundation/mod.ts"
import {
  EmergencyAdmission,
  EmergencyIssuer,
  InvalidSessionToken,
  type PrincipalType,
} from "../../auth/mod.ts"
import { readAccessPolicy } from "./access-policy.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { lockAccess } from "./duty-conflicts.ts"
import {
  DesignateEmergencyAccountInput,
  type EmergencyAccount,
  type EmergencySignIn,
  EmergencySignInScopeInput,
  EmergencySignInService,
  type EmergencySignInSetup,
  type EmergencyWindow,
  EndEmergencyAccountInput,
  ListEmergencySignInsInput,
  minimumEmergencyAccounts,
  OpenEmergencyWindowInput,
  ReviewEmergencySignInInput,
} from "./emergency-sign-in-contract.ts"
import { EmergencySignInNotFound, EmergencySignInRefused, EmergencyTooLong } from "./errors.ts"
import { requireActiveMember } from "./recipients.ts"
import { scopedCommand } from "./scoped-command.ts"

const windowIsOpen = and(isNull(emergencyWindows.closedAt), gt(emergencyWindows.endsAt, sql`now()`))

const toAccount = (row: typeof emergencyAccounts.$inferSelect): EmergencyAccount => ({
  id: row.id,
  userAccountId: row.userAccountId,
  subject: row.subject,
  reason: row.reason,
  designatedBy: row.designatedBy,
  designatedAt: row.createdAt.toISOString(),
  acceptedAt: row.acceptedAt?.toISOString() ?? null,
})

const toWindow = (row: typeof emergencyWindows.$inferSelect): EmergencyWindow => ({
  id: row.id,
  reason: row.reason,
  openedBy: row.openedBy,
  openedAt: row.createdAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
})

const toSignIn = (row: typeof emergencySignIns.$inferSelect): EmergencySignIn => ({
  id: row.id,
  userAccountId: row.userAccountId,
  because: row.windowId === null ? "provider_unavailable" : "window",
  signedInAt: row.createdAt.toISOString(),
  review:
    row.reviewedAt === null
      ? null
      : {
          justified: row.justified!,
          note: row.note!,
          reviewedBy: row.reviewedBy!,
          reviewedAt: row.reviewedAt.toISOString(),
        },
})

export const makeEmergencySignInService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const trusted = yield* Effect.serviceOption(EmergencyIssuer)
  const authorized = scopedCommand(authorization)

  const refuse = (tenantId: string, reason: EmergencySignInRefused["reason"]) =>
    Effect.fail(new EmergencySignInRefused({ tenantId, reason }))

  /** An emergency sign-in works in the ERP but cannot make itself last or judge itself. */
  const requireNormalSignIn = (tenantId: string, { authentication }: PrincipalType) =>
    authentication === "emergency" ? refuse(tenantId, "emergency_session") : Effect.void

  const requireIssuer = (tenantId: string) =>
    Option.isNone(trusted)
      ? refuse(tenantId, "not_configured")
      : Effect.succeed(trusted.value.issuer)

  /** The current designations of a tenant at the issuer that is trusted now. */
  const readAccounts = Effect.fnUntraced(function* (tenantId: string, userAccountId?: string) {
    if (Option.isNone(trusted)) return []

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(emergencyAccounts)
          .where(
            and(
              eq(emergencyAccounts.tenantId, tenantId),
              eq(emergencyAccounts.issuer, trusted.value.issuer),
              isNull(emergencyAccounts.endedAt),
              userAccountId === undefined
                ? undefined
                : eq(emergencyAccounts.userAccountId, userAccountId),
            ),
          )
          .orderBy(asc(emergencyAccounts.id)),
      "authorization.emergency_sign_in.accounts",
    )

    return rows.map(toAccount)
  })

  const readWindow = (tenantId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(emergencyWindows)
            .where(and(eq(emergencyWindows.tenantId, tenantId), windowIsOpen)),
        "authorization.emergency_sign_in.window",
      )
      .pipe(Effect.map(([row]) => (row === undefined ? null : toWindow(row))))

  /** Lets the person themselves through: what they do here gives them nothing they do not have. */
  const asMember = Effect.fnUntraced(function* (
    input: Schema.Codec.Encoded<typeof EmergencySignInScopeInput>,
  ) {
    const { principal, tenantId } =
      yield* Schema.decodeUnknownEffect(EmergencySignInScopeInput)(input)

    yield* requireActiveMember(authorization, tenantId, principal.userAccountId)
    const [account] = yield* readAccounts(tenantId, principal.userAccountId)

    return { principal, tenantId, account }
  })

  const setup = Effect.fn("EmergencySignInService.setup")(function* (
    input: Schema.Codec.Encoded<typeof EmergencySignInScopeInput>,
  ) {
    const { tenantId } = yield* authorized(
      EmergencySignInScopeInput,
      AuthorizationCapabilities.emergencySignInConfigure,
    )(input)

    const accounts = yield* readAccounts(tenantId)
    const accepted = accounts.filter(({ acceptedAt }) => acceptedAt !== null)

    return {
      configured: Option.isSome(trusted),
      accounts,
      enough: accepted.length >= minimumEmergencyAccounts,
      window: yield* readWindow(tenantId),
    } satisfies EmergencySignInSetup
  })

  const designate = Effect.fn("EmergencySignInService.designate")(function* (
    input: Schema.Codec.Encoded<typeof DesignateEmergencyAccountInput>,
  ) {
    const { principal, tenantId, userAccountId, subject, reason } = yield* authorized(
      DesignateEmergencyAccountInput,
      AuthorizationCapabilities.emergencySignInConfigure,
    )(input)

    const issuer = yield* requireIssuer(tenantId)
    yield* requireNormalSignIn(tenantId, principal)

    if (userAccountId === principal.userAccountId) return yield* refuse(tenantId, "own_account")

    yield* requireActiveMember(authorization, tenantId, userAccountId)

    const [written] = yield* database
      .query(
        (db) =>
          db
            .insert(emergencyAccounts)
            .values({
              tenantId,
              userAccountId,
              issuer,
              subject,
              reason,
              designatedBy: principal.userAccountId,
            })
            .returning(),
        "authorization.emergency_sign_in.designate",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "emergency_accounts_subject_key") ||
          isDatabaseConstraint(error, "emergency_accounts_member_key")
            ? new EmergencySignInRefused({ tenantId, reason: "already_designated" })
            : error,
        ),
      )

    return toAccount(written!)
  })

  const own = Effect.fn("EmergencySignInService.own")(function* (
    input: Schema.Codec.Encoded<typeof EmergencySignInScopeInput>,
  ) {
    return (yield* asMember(input)).account ?? null
  })

  const accept = Effect.fn("EmergencySignInService.accept")(function* (
    input: Schema.Codec.Encoded<typeof EmergencySignInScopeInput>,
  ) {
    const { principal, tenantId, account } = yield* asMember(input)
    yield* requireNormalSignIn(tenantId, principal)

    if (account === undefined) {
      return yield* Effect.fail(
        new EmergencySignInNotFound({ tenantId, id: principal.userAccountId }),
      )
    }

    const [written] = yield* database.query(
      (db) =>
        db
          .update(emergencyAccounts)
          .set({ acceptedAt: sql`now()` })
          .where(
            and(
              eq(emergencyAccounts.id, account.id),
              isNull(emergencyAccounts.acceptedAt),
              isNull(emergencyAccounts.endedAt),
            ),
          )
          .returning(),
      "authorization.emergency_sign_in.accept",
    )

    return written === undefined ? yield* refuse(tenantId, "already_accepted") : toAccount(written)
  })

  const end = Effect.fn("EmergencySignInService.end")(function* (
    input: Schema.Codec.Encoded<typeof EndEmergencyAccountInput>,
  ) {
    const { principal, tenantId, id } = yield* authorized(
      EndEmergencyAccountInput,
      AuthorizationCapabilities.emergencySignInConfigure,
    )(input)

    const ended = yield* database.query(
      (db) =>
        db
          .update(emergencyAccounts)
          .set({ endedAt: sql`now()`, endedBy: principal.userAccountId })
          .where(
            and(
              eq(emergencyAccounts.tenantId, tenantId),
              eq(emergencyAccounts.id, id),
              isNull(emergencyAccounts.endedAt),
            ),
          )
          .returning({ id: emergencyAccounts.id }),
      "authorization.emergency_sign_in.end",
    )

    if (ended.length === 0) return yield* Effect.fail(new EmergencySignInNotFound({ tenantId, id }))
  })

  const openWindow = Effect.fn("EmergencySignInService.openWindow")(function* (
    input: Schema.Codec.Encoded<typeof OpenEmergencyWindowInput>,
  ) {
    const { principal, tenantId, hours, reason } = yield* authorized(
      OpenEmergencyWindowInput,
      AuthorizationCapabilities.emergencySignInConfigure,
    )(input)

    yield* requireIssuer(tenantId)
    yield* requireNormalSignIn(tenantId, principal)
    const { emergencyHours: allowedHours } = yield* readAccessPolicy(database, tenantId)

    if (hours > allowedHours) {
      return yield* Effect.fail(new EmergencyTooLong({ tenantId, allowedHours }))
    }

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* lockAccess(database, tenantId)

        if ((yield* readWindow(tenantId)) !== null) return yield* refuse(tenantId, "window_open")

        const [written] = yield* database.query(
          (db) =>
            db
              .insert(emergencyWindows)
              .values({
                tenantId,
                reason,
                openedBy: principal.userAccountId,
                endsAt: sql`now() + make_interval(hours => ${hours})`,
              })
              .returning(),
          "authorization.emergency_sign_in.open_window",
        )

        return toWindow(written!)
      }),
      "authorization.emergency_sign_in.open_window",
    )
  })

  const closeWindow = Effect.fn("EmergencySignInService.closeWindow")(function* (
    input: Schema.Codec.Encoded<typeof EmergencySignInScopeInput>,
  ) {
    const { principal, tenantId } = yield* authorized(
      EmergencySignInScopeInput,
      AuthorizationCapabilities.emergencySignInConfigure,
    )(input)

    yield* database.query(
      (db) =>
        db
          .update(emergencyWindows)
          .set({ closedAt: sql`now()`, closedBy: principal.userAccountId })
          .where(and(eq(emergencyWindows.tenantId, tenantId), windowIsOpen)),
      "authorization.emergency_sign_in.close_window",
    )
  })

  const list = Effect.fn("EmergencySignInService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListEmergencySignInsInput>,
  ) {
    const { tenantId, toReview, limit } = yield* authorized(
      ListEmergencySignInsInput,
      AuthorizationCapabilities.emergencySignInReview,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(emergencySignIns)
          .where(
            and(
              eq(emergencySignIns.tenantId, tenantId),
              toReview === true ? isNull(emergencySignIns.reviewedAt) : undefined,
            ),
          )
          .orderBy(desc(emergencySignIns.id))
          .limit(limit ?? 100),
      "authorization.emergency_sign_in.list",
    )

    return rows.map(toSignIn)
  })

  const review = Effect.fn("EmergencySignInService.review")(function* (
    input: Schema.Codec.Encoded<typeof ReviewEmergencySignInInput>,
  ) {
    const { principal, tenantId, id, justified, note } = yield* authorized(
      ReviewEmergencySignInInput,
      AuthorizationCapabilities.emergencySignInReview,
    )(input)

    yield* requireNormalSignIn(tenantId, principal)

    const thisSignIn = and(eq(emergencySignIns.tenantId, tenantId), eq(emergencySignIns.id, id))

    const [found] = yield* database.query(
      (db) => db.select().from(emergencySignIns).where(thisSignIn),
      "authorization.emergency_sign_in.get",
    )

    if (found === undefined) {
      return yield* Effect.fail(new EmergencySignInNotFound({ tenantId, id }))
    }

    if (found.userAccountId === principal.userAccountId) {
      return yield* refuse(tenantId, "own_sign_in")
    }

    const [written] = yield* database.query(
      (db) =>
        db
          .update(emergencySignIns)
          .set({
            justified,
            note,
            reviewedBy: principal.userAccountId,
            reviewedAt: sql`now()`,
          })
          .where(and(thisSignIn, isNull(emergencySignIns.reviewedAt)))
          .returning(),
      "authorization.emergency_sign_in.review",
    )

    return written === undefined ? yield* refuse(tenantId, "already_reviewed") : toSignIn(written)
  })

  return {
    setup,
    designate,
    own,
    accept,
    end,
    openWindow,
    closeWindow,
    list,
    review,
  } satisfies EmergencySignInService
})

export const EmergencySignInLive = Layer.effect(EmergencySignInService, makeEmergencySignInService)

export const makeEmergencyAdmission = Effect.gen(function* () {
  const database = yield* Database

  const admit = Effect.fn("EmergencyAdmission.admit")(function* ({
    issuer,
    subject,
    tokenHash,
    providerAvailable,
    tenantId,
  }: Parameters<EmergencyAdmission["admit"]>[0]) {
    const open = yield* database.query(
      (db) =>
        db
          .select({ account: emergencyAccounts, windowId: emergencyWindows.id })
          .from(emergencyAccounts)
          .innerJoin(
            tenantMemberships,
            and(
              eq(tenantMemberships.tenantId, emergencyAccounts.tenantId),
              eq(tenantMemberships.userAccountId, emergencyAccounts.userAccountId),
              eq(tenantMemberships.status, "active"),
            ),
          )
          .leftJoin(
            emergencyWindows,
            and(eq(emergencyWindows.tenantId, emergencyAccounts.tenantId), windowIsOpen),
          )
          .where(
            and(
              eq(emergencyAccounts.issuer, issuer),
              eq(emergencyAccounts.subject, subject),
              isNull(emergencyAccounts.endedAt),
              isNotNull(emergencyAccounts.acceptedAt),
              providerAvailable ? isNotNull(emergencyWindows.id) : undefined,
              tenantId === undefined ? undefined : eq(emergencyAccounts.tenantId, tenantId),
            ),
          )
          .orderBy(asc(emergencyAccounts.id)),
      "authorization.emergency_sign_in.admit",
    )

    const [first] = open

    if (first === undefined) return yield* Effect.fail(new InvalidSessionToken({}))

    // Two tenants can give one subject to two different people; a token is one person.
    const { userAccountId } = first.account
    const admitted = open.filter(({ account }) => account.userAccountId === userAccountId)

    // Nobody gets in unrecorded: when this fails, the sign-in fails.
    yield* database.query(
      (db) =>
        db
          .insert(emergencySignIns)
          .values(
            admitted.map(({ account, windowId }) => ({
              tenantId: account.tenantId,
              emergencyAccountId: account.id,
              userAccountId,
              tokenHash,
              windowId: providerAvailable ? windowId : null,
            })),
          )
          .onConflictDoNothing(),
      "authorization.emergency_sign_in.record",
    )

    return { userAccountId, tenantIds: admitted.map(({ account }) => account.tenantId) }
  })

  return { admit } satisfies EmergencyAdmission
})

export const EmergencyAdmissionLive = Layer.effect(EmergencyAdmission, makeEmergencyAdmission)
