import { and, eq, inArray } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { emailPreferences, emailRequirements } from "../../../../db/schema/communication.ts"
import {
  Database,
  DatabaseFailure,
  type DatabaseService,
} from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
  TenantMembershipNotActive,
} from "../../../../framework/modules/authorization/mod.ts"
import { CommunicationCapabilities } from "./capabilities.ts"
import {
  type EmailKind,
  EmailKinds,
  EmailPreference,
  EmailRequirement,
  type EmailSeverity,
  ListMyEmailPreferencesInput,
  SetEmailRequirementInput,
  SetMyEmailPreferenceInput,
} from "./email-preference-contract.ts"

const order = { low: 0, medium: 1, high: 2 } as const satisfies Record<EmailSeverity, number>

const undecodable = (cause: Schema.SchemaError) =>
  new DatabaseFailure({ operation: "communication.email_preference.decode", cause })

const requirementsOf = (database: DatabaseService, tenantId: string) =>
  database.query(
    (db) => db.select().from(emailRequirements).where(eq(emailRequirements.tenantId, tenantId)),
    "communication.email_requirement.list",
  )

/**
 * Who of these users turned off a message of this kind and severity. The tenant's requirement wins
 * over the preference (ADR-0201 decision 6).
 */
export const usersWithoutEmail = Effect.fnUntraced(function* (
  database: DatabaseService,
  message: {
    readonly tenantId: string
    readonly kind: EmailKind
    readonly severity: EmailSeverity
  },
  userAccountIds: ReadonlyArray<string>,
) {
  const required = (yield* requirementsOf(database, message.tenantId)).find(
    ({ kind }) => kind === message.kind,
  )?.requiredFrom

  if (required !== undefined && required !== null && order[message.severity] >= order[required]) {
    return new Set<string>()
  }

  const off = yield* database.query(
    (db) =>
      db
        .select({ userAccountId: emailPreferences.userAccountId })
        .from(emailPreferences)
        .where(
          and(
            eq(emailPreferences.tenantId, message.tenantId),
            eq(emailPreferences.kind, message.kind),
            eq(emailPreferences.wanted, false),
            inArray(emailPreferences.userAccountId, [...userAccountIds]),
          ),
        ),
    "communication.email_preference.off",
  )

  return new Set(off.map((row) => row.userAccountId))
})

/** Which e-mail a user wants, and which the tenant sends anyway. */
export const makeEmailPreferenceService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)

  /** A person's own setting needs no permission beyond being a member. */
  const requireMember = Effect.fnUntraced(function* (tenantId: string, userAccountId: string) {
    const { status } = yield* authorization.getMember({ tenantId, userAccountId })

    if (status !== "active") {
      return yield* Effect.fail(new TenantMembershipNotActive({ tenantId, userAccountId }))
    }
  })

  const preferencesOf = Effect.fnUntraced(function* (tenantId: string, userAccountId: string) {
    const stored = yield* database.query(
      (db) =>
        db
          .select({ kind: emailPreferences.kind, wanted: emailPreferences.wanted })
          .from(emailPreferences)
          .where(
            and(
              eq(emailPreferences.tenantId, tenantId),
              eq(emailPreferences.userAccountId, userAccountId),
            ),
          ),
      "communication.email_preference.list",
    )

    const wanted = new Map(stored.map((row) => [row.kind, row.wanted]))

    const required = new Map(
      (yield* requirementsOf(database, tenantId)).map((row) => [row.kind, row.requiredFrom]),
    )

    return yield* Effect.forEach(EmailKinds, (kind) =>
      Schema.decodeUnknownEffect(EmailPreference)({
        kind,
        wanted: wanted.get(kind) ?? true,
        requiredFrom: required.get(kind) ?? null,
      }).pipe(Effect.mapError(undecodable)),
    )
  })

  /** Every kind with what the caller gets of it. */
  const listMine = Effect.fn("EmailPreferenceService.listMine")(function* (
    input: Schema.Codec.Encoded<typeof ListMyEmailPreferencesInput>,
  ) {
    const { principal, tenantId } = yield* Schema.decodeUnknownEffect(ListMyEmailPreferencesInput)(
      input,
    )

    yield* requireMember(tenantId, principal.userAccountId)

    return yield* preferencesOf(tenantId, principal.userAccountId)
  })

  /** Turns the caller's own e-mail of a kind on or off. The notice inside tumaata stays. */
  const setMine = Effect.fn("EmailPreferenceService.setMine")(function* (
    input: Schema.Codec.Encoded<typeof SetMyEmailPreferenceInput>,
  ) {
    const { principal, tenantId, kind, wanted } =
      yield* Schema.decodeUnknownEffect(SetMyEmailPreferenceInput)(input)

    const { userAccountId } = principal
    yield* requireMember(tenantId, userAccountId)

    yield* database.query(
      (db) =>
        db
          .insert(emailPreferences)
          .values({ tenantId, userAccountId, kind, wanted })
          .onConflictDoUpdate({
            target: [
              emailPreferences.tenantId,
              emailPreferences.userAccountId,
              emailPreferences.kind,
            ],
            set: { wanted, updatedAt: new Date() },
          }),
      "communication.email_preference.set",
    )

    return yield* preferencesOf(tenantId, userAccountId)
  })

  /** From which severity on everybody gets a kind, whatever they chose. */
  const setRequirement = Effect.fn("EmailPreferenceService.setRequirement")(function* (
    input: Schema.Codec.Encoded<typeof SetEmailRequirementInput>,
  ) {
    const { principal, tenantId, kind, requiredFrom } = yield* authorized(
      SetEmailRequirementInput,
      CommunicationCapabilities.emailRequirementConfigure,
    )(input)

    const setBy = principal.userAccountId

    const [row] = yield* database.query(
      (db) =>
        db
          .insert(emailRequirements)
          .values({ tenantId, kind, requiredFrom, setBy })
          .onConflictDoUpdate({
            target: [emailRequirements.tenantId, emailRequirements.kind],
            set: { requiredFrom, setBy, updatedAt: new Date() },
          })
          .returning(),
      "communication.email_requirement.set",
    )

    return yield* Schema.decodeUnknownEffect(EmailRequirement)({
      kind: row!.kind,
      requiredFrom: row!.requiredFrom,
      setBy: row!.setBy,
      setAt: row!.updatedAt.toISOString(),
    }).pipe(Effect.mapError(undecodable))
  })

  return { listMine, setMine, setRequirement }
})

export type EmailPreferenceService = Effect.Success<typeof makeEmailPreferenceService>

export const EmailPreferenceService = Context.Service<EmailPreferenceService>(
  "tumaata/EmailPreferenceService",
)

export const EmailPreferenceLive = Layer.effect(EmailPreferenceService, makeEmailPreferenceService)
