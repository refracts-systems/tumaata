import * as Clock from "effect/Clock"
import * as Digest from "effect/crypto/Digest"
import * as SecureRandom from "effect/crypto/SecureRandom"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import {
  ExternalSubjectNotFound,
  UserAccountNotFound,
  UserAccountService,
} from "../../identity/mod.ts"
import { omitUndefined } from "../../../foundation/mod.ts"
import {
  ApplicationAdmission,
  AuthService,
  CreateTenantInput,
  EmergencyAdmission,
  type ExternalIdentityType,
  IdentityProvider,
  type IdentityProviderContract,
  type IssuedSession,
  IssueSessionInput,
  Principal,
  Tenant,
} from "./contract.ts"
import {
  InvalidSessionToken,
  SessionUserAccountDisabled,
  SessionUserAccountNotFound,
} from "./errors.ts"
import { makePostgresAuthStore } from "./postgres.ts"
import { tenantDate } from "./tenant-date.ts"

const encodeToken = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "")

const makeToken = (random: SecureRandom.SecureRandom["Service"]) =>
  random.randomBytes(32).pipe(Effect.map(encodeToken))

const hashToken = (digest: Digest.Digest["Service"], token: string) =>
  digest.digestHex(Digest.sha256, new TextEncoder().encode(token))

const normalizeTenant = (input: Schema.Schema.Type<typeof CreateTenantInput>) => ({
  slug: input.slug.trim().toLowerCase(),
  timezone: input.timezone?.trim() ?? "UTC",
})

export const makeAuthService = Effect.gen(function* () {
  const store = yield* makePostgresAuthStore
  const userAccounts = yield* UserAccountService
  const random = yield* SecureRandom.SecureRandom
  const digest = yield* Digest.Digest
  const clock = yield* Clock.Clock
  const identityProvider = yield* Effect.serviceOption(IdentityProvider)
  const emergencyAdmission = yield* Effect.serviceOption(EmergencyAdmission)
  const applicationAdmission = yield* Effect.serviceOption(ApplicationAdmission)
  const now = () => new Date(clock.currentTimeMillisUnsafe())

  const findTenantBySlug = Effect.fn("auth.findTenantBySlug")(function* (slug: string) {
    const normalized = slug.trim().toLowerCase()

    return yield* store
      .findTenantBySlug(normalized)
      .pipe(
        Effect.map((tenant) =>
          tenant === undefined ? undefined : ({ ...tenant } satisfies Tenant),
        ),
      )
  })

  const currentTenantDay = Effect.fn("auth.currentTenantDay")(function* (tenantId: string) {
    const tenant = yield* store.findTenantById(tenantId)

    if (tenant === undefined) return undefined
    const now = yield* Clock.currentTimeMillis

    return {
      date: yield* tenantDate(tenant, now),
      timeZone: tenant.timezone,
      startedOn: yield* tenantDate(tenant, tenant.createdAt.getTime()),
    }
  })

  const currentTenantDate = (tenantId: string) =>
    Effect.map(currentTenantDay(tenantId), (day) => day?.date)

  const createTenant = Effect.fn("auth.createTenant")(function* (
    input: Schema.Codec.Encoded<typeof CreateTenantInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(CreateTenantInput)(input)
    const { slug, timezone } = normalizeTenant(decoded)

    return yield* store
      .createTenant(slug, timezone)
      .pipe(Effect.map((tenant) => ({ ...tenant }) satisfies Tenant))
  })

  const issueSession = Effect.fn("auth.issueSession")(function* (
    input: Schema.Codec.Encoded<typeof IssueSessionInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(IssueSessionInput)(input)

    const account = yield* userAccounts
      .getAuthenticationState(decoded.userAccountId)
      .pipe(
        Effect.mapError((error) =>
          error instanceof UserAccountNotFound || error instanceof Schema.SchemaError
            ? new SessionUserAccountNotFound({ userAccountId: decoded.userAccountId })
            : error,
        ),
      )

    if (account.status === "disabled") {
      return yield* Effect.fail(
        new SessionUserAccountDisabled({ userAccountId: decoded.userAccountId }),
      )
    }

    const token = yield* makeToken(random)
    const tokenHash = yield* hashToken(digest, token)

    const row = yield* store.createSession(
      decoded.userAccountId,
      tokenHash,
      new Date(clock.currentTimeMillisUnsafe() + decoded.ttlSeconds * 1000),
    )

    return {
      token,
      session: {
        id: row.id,
        userAccountId: row.userAccountId,
        expiresAt: row.expiresAt.toISOString(),
      },
    } satisfies IssuedSession
  })

  /** The account of a subject at the normal issuer. */
  const mappedAccount = ({ issuer, subject }: ExternalIdentityType) =>
    userAccounts.resolveExternalSubject({ issuer, subject }).pipe(
      Effect.map(({ id }) => ({ userAccountId: id, authentication: "external" as const })),
      Effect.mapError((error) =>
        error instanceof ExternalSubjectNotFound || error instanceof Schema.SchemaError
          ? new InvalidSessionToken({})
          : error,
      ),
    )

  /** The account that a tenant designated for this subject, while it lets emergency accounts in. */
  const emergencyAccount = Effect.fnUntraced(function* (
    { issuer, subject }: ExternalIdentityType,
    providerAvailable: boolean,
    token: string,
    tenantId: string | undefined,
  ) {
    if (Option.isNone(emergencyAdmission)) return yield* Effect.fail(new InvalidSessionToken({}))

    const tokenHash = yield* hashToken(digest, token)

    const admitted = yield* emergencyAdmission.value.admit({
      issuer,
      subject,
      tokenHash,
      providerAvailable,
      tenantId,
    })

    return { ...admitted, authentication: "emergency" as const }
  })

  const authenticateLocal = Effect.fnUntraced(function* (token: string) {
    const tokenHash = yield* hashToken(digest, token)
    const row = yield* store.findActiveSession(tokenHash, now())

    if (row === undefined) return yield* Effect.fail(new InvalidSessionToken({}))

    const account = yield* userAccounts
      .getAuthenticationState(row.userAccountId)
      .pipe(
        Effect.mapError((error) =>
          error instanceof UserAccountNotFound || error instanceof Schema.SchemaError
            ? new InvalidSessionToken({})
            : error,
        ),
      )

    if (
      account.status === "disabled" ||
      (account.sessionInvalidatedAt !== null &&
        row.createdAt.getTime() <= Date.parse(account.sessionInvalidatedAt))
    )
      return yield* Effect.fail(new InvalidSessionToken({}))

    return {
      userAccountId: row.userAccountId,
      sessionId: row.id,
      authentication: "local" as const,
    } satisfies Schema.Schema.Type<typeof Principal>
  })

  /** Lets an account in with something that was issued then, unless it is closed or signed out since. */
  const requireOpen = Effect.fnUntraced(function* (userAccountId: string, issuedAt: number) {
    const state = yield* userAccounts
      .getAuthenticationState(userAccountId)
      .pipe(
        Effect.mapError((error) =>
          error instanceof UserAccountNotFound || error instanceof Schema.SchemaError
            ? new InvalidSessionToken({})
            : error,
        ),
      )

    if (
      state.status === "disabled" ||
      (state.sessionInvalidatedAt !== null &&
        issuedAt * 1_000 <= Date.parse(state.sessionInvalidatedAt))
    )
      return yield* Effect.fail(new InvalidSessionToken({}))
  })

  const authenticateExternal = Effect.fnUntraced(function* (
    provider: IdentityProviderContract,
    token: string,
    tenantId: string | undefined,
  ) {
    const external = yield* provider.authenticate(token)

    const account =
      external.emergency === undefined
        ? yield* mappedAccount(external)
        : yield* emergencyAccount(external, external.emergency.providerAvailable, token, tenantId)

    yield* requireOpen(account.userAccountId, external.issuedAt)

    const sessionId = yield* hashToken(digest, `${external.issuer}\u0000${external.subject}`).pipe(
      Effect.map((hash) => `external:${hash}`),
    )

    return {
      ...account,
      sessionId,
      externalIssuer: external.issuer,
      externalSubject: external.subject,
      ...omitUndefined({ signInId: external.signInId }),
    } satisfies Schema.Schema.Type<typeof Principal>
  })

  /** An application acts in the one tenant that installed it, and each request has to name that tenant. */
  const authenticateApplication = Effect.fnUntraced(function* (
    admission: NonNullable<ReturnType<ApplicationAdmission["admit"]>>,
    requested: string | undefined,
  ) {
    const { applicationId, tenantId, person } = yield* admission

    if (requested !== tenantId) return yield* Effect.fail(new InvalidSessionToken({}))

    const sessionId = `application:${applicationId}`

    if (person === undefined) {
      return {
        userAccountId: applicationId,
        sessionId,
        authentication: "application" as const,
        tenantIds: [tenantId],
      }
    }

    yield* requireOpen(person.userAccountId, person.issuedAt)

    return {
      userAccountId: person.userAccountId,
      applicationId,
      sessionId: `${sessionId}:${person.userAccountId}`,
      authentication: "delegated" as const,
      tenantIds: [tenantId],
    }
  })

  const authenticate: AuthService["authenticate"] = Effect.fn("auth.authenticate")(function* (
    token: string,
    tenantId?: string,
  ) {
    const application = Option.getOrUndefined(applicationAdmission)?.admit(token)

    if (application !== undefined) return yield* authenticateApplication(application, tenantId)

    return yield* Option.match(identityProvider, {
      onNone: (): ReturnType<AuthService["authenticate"]> => authenticateLocal(token),
      onSome: (provider) => authenticateExternal(provider, token, tenantId),
    })
  })

  const revoke = Effect.fn("auth.revoke")(function* (sessionId: string) {
    if (sessionId.startsWith("external:")) return

    if (!(yield* store.revokeSession(sessionId, now()))) {
      return yield* Effect.fail(new InvalidSessionToken({}))
    }
  })

  return {
    findTenantBySlug,
    currentTenantDay,
    currentTenantDate,
    createTenant,
    issueSession,
    authenticate,
    revoke,
  } satisfies AuthService
})
