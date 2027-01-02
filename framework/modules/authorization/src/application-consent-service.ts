import { and, asc, desc, eq, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  applicationCapabilities,
  applicationChanges,
  applicationConsents,
  applications,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import { Database } from "../../../foundation/mod.ts"
import type { Principal } from "../../auth/mod.ts"
import {
  AgreedPerson,
  AgreeToApplicationInput,
  ApplicationChange,
  ApplicationConsentInput,
  ApplicationConsentService,
  ApplicationConsentsInput,
  ApplicationForPeople,
} from "./application-consent-contract.ts"
import { ApplicationManifest } from "./application-contract.ts"
import { consentInForce, isApplication } from "./application-grants.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { ApplicationConsentRefused, ApplicationNotFound, AuthorizationDenied } from "./errors.ts"
import { scopedCommand } from "./scoped-command.ts"

const latest = 200

/** A normal sign-in of a person, not one that an application or an emergency gave. */
const isOwnSignIn = ({ authentication }: Principal) =>
  authentication === undefined || authentication === "local" || authentication === "external"

const same = (one: ReadonlyArray<string>, other: ReadonlyArray<string>) =>
  new Set(one).symmetricDifference(new Set(other)).size === 0

export const makeApplicationConsentService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)

  /** Decodes what a person asks about their own consent. */
  const asPerson =
    <T extends typeof ApplicationConsentsInput.Type>(schema: Schema.Decoder<T>) =>
    (input: Schema.Codec.Encoded<typeof schema>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(schema)(input)
        const { principal, tenantId } = decoded

        const [member] = isOwnSignIn(principal)
          ? yield* database.query(
              (db) =>
                db
                  .select({ status: tenantMemberships.status })
                  .from(tenantMemberships)
                  .where(
                    and(
                      eq(tenantMemberships.userAccountId, principal.userAccountId),
                      eq(tenantMemberships.tenantId, tenantId),
                    ),
                  ),
              "authorization.application.consent.member",
            )
          : []

        return member?.status === "active"
          ? decoded
          : yield* Effect.fail(
              new ApplicationConsentRefused({ tenantId, reason: "ApplicationConsentNotAPerson" }),
            )
      })

  const list = Effect.fn("ApplicationConsentService.list")(function* (
    input: Schema.Codec.Encoded<typeof ApplicationConsentsInput>,
  ) {
    const { principal, tenantId } = yield* asPerson(ApplicationConsentsInput)(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            id: applications.id,
            manifest: applications.manifest,
            scopes: sql<
              Array<string>
            >`array_agg(distinct ${applicationCapabilities.capability} order by ${applicationCapabilities.capability})`,
            agreed: applicationConsents.scopes,
            since: applicationConsents.createdAt,
            lastUsedOn: applicationConsents.lastUsedOn,
          })
          .from(applications)
          .innerJoin(
            applicationCapabilities,
            and(
              eq(applicationCapabilities.tenantId, applications.tenantId),
              eq(applicationCapabilities.applicationId, applications.id),
              eq(applicationCapabilities.forPeople, true),
            ),
          )
          .leftJoin(
            applicationConsents,
            and(
              eq(applicationConsents.tenantId, applications.tenantId),
              eq(applicationConsents.applicationId, applications.id),
              eq(applicationConsents.userAccountId, principal.userAccountId),
              isNull(applicationConsents.endedAt),
            ),
          )
          .where(and(eq(applications.tenantId, tenantId), isNull(applications.removedAt)))
          .groupBy(applications.id, applicationConsents.id)
          .orderBy(asc(applications.id)),
      "authorization.application.consent.list",
    )

    return yield* Effect.forEach(rows, ({ id, manifest, scopes, agreed, since, lastUsedOn }) =>
      Effect.flatMap(Schema.decodeUnknownEffect(ApplicationManifest)(manifest), ({ name }) =>
        Schema.decodeUnknownEffect(ApplicationForPeople)({
          id,
          name,
          scopes,
          agreed:
            agreed === null || since === null
              ? null
              : { scopes: agreed, since: since.toISOString(), lastUsedOn },
        }),
      ),
    )
  })

  const endNow = (tenantId: string, applicationId: string, userAccountId: string) =>
    database.query(
      (db) =>
        db
          .update(applicationConsents)
          .set({ endedAt: sql`now()` })
          .where(consentInForce(tenantId, applicationId, userAccountId)),
      "authorization.application.consent.end",
    )

  const agree = Effect.fn("ApplicationConsentService.agree")(function* (
    input: Schema.Codec.Encoded<typeof AgreeToApplicationInput>,
  ) {
    const { principal, tenantId, applicationId, scopes } =
      yield* asPerson(AgreeToApplicationInput)(input)

    const { userAccountId } = principal

    yield* database.withTransaction(
      Effect.gen(function* () {
        // A change of the application, its removal, and another consent wait for this one.
        const [found] = yield* database.query(
          (db) =>
            db
              .select({ id: applications.id })
              .from(applications)
              .where(
                and(
                  eq(applications.tenantId, tenantId),
                  eq(applications.id, applicationId),
                  isNull(applications.removedAt),
                ),
              )
              .for("update"),
          "authorization.application.consent.lock",
        )

        const asked = yield* database.query(
          (db) =>
            db
              .selectDistinct({ capability: applicationCapabilities.capability })
              .from(applicationCapabilities)
              .where(
                and(
                  eq(applicationCapabilities.tenantId, tenantId),
                  eq(applicationCapabilities.applicationId, applicationId),
                  eq(applicationCapabilities.forPeople, true),
                ),
              ),
          "authorization.application.consent.asked",
        )

        if (found === undefined || asked.length === 0) {
          return yield* Effect.fail(new ApplicationNotFound({ tenantId, applicationId }))
        }

        const isWhatWasSeen = same(
          scopes,
          asked.map(({ capability }) => capability),
        )

        if (!isWhatWasSeen) {
          return yield* Effect.fail(
            new ApplicationConsentRefused({
              tenantId,
              reason: "ApplicationConsentScopesChanged",
            }),
          )
        }

        yield* endNow(tenantId, applicationId, userAccountId)
        yield* database.query(
          (db) =>
            db
              .insert(applicationConsents)
              .values({ tenantId, applicationId, userAccountId, scopes: [...new Set(scopes)] }),
          "authorization.application.consent.agree",
        )
      }),
      "authorization.application.consent.atomic",
    )
  })

  const end = Effect.fn("ApplicationConsentService.end")(function* (
    input: Schema.Codec.Encoded<typeof ApplicationConsentInput>,
  ) {
    const { principal, tenantId, applicationId } = yield* asPerson(ApplicationConsentInput)(input)

    yield* endNow(tenantId, applicationId, principal.userAccountId)
  })

  const people = Effect.fn("ApplicationConsentService.people")(function* (
    input: Schema.Codec.Encoded<typeof ApplicationConsentsInput>,
  ) {
    const { principal, tenantId } =
      yield* Schema.decodeUnknownEffect(ApplicationConsentsInput)(input)

    if (!isApplication(principal)) {
      return yield* Effect.fail(
        new AuthorizationDenied({
          tenantId,
          capability: AuthorizationCapabilities.tenantMembershipRead,
        }),
      )
    }

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            userAccountId: applicationConsents.userAccountId,
            scopes: applicationConsents.scopes,
            since: applicationConsents.createdAt,
          })
          .from(applicationConsents)
          .innerJoin(
            tenantMemberships,
            and(
              eq(tenantMemberships.userAccountId, applicationConsents.userAccountId),
              eq(tenantMemberships.tenantId, applicationConsents.tenantId),
              eq(tenantMemberships.status, "active"),
            ),
          )
          .where(
            and(
              eq(applicationConsents.tenantId, tenantId),
              eq(applicationConsents.applicationId, principal.userAccountId),
              isNull(applicationConsents.endedAt),
            ),
          )
          .orderBy(asc(applicationConsents.id)),
      "authorization.application.consent.people",
    )

    return yield* Schema.decodeUnknownEffect(Schema.Array(AgreedPerson))(
      rows.map(({ since, ...person }) => ({ ...person, since: since.toISOString() })),
    )
  })

  const readChanges = Effect.fnUntraced(function* (
    tenantId: string,
    applicationId: string,
    userAccountId?: string,
  ) {
    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(applicationChanges)
          .where(
            and(
              eq(applicationChanges.tenantId, tenantId),
              eq(applicationChanges.applicationId, applicationId),
              userAccountId === undefined
                ? undefined
                : eq(applicationChanges.userAccountId, userAccountId),
            ),
          )
          .orderBy(desc(applicationChanges.createdAt), desc(applicationChanges.id))
          .limit(latest),
      "authorization.application.changes",
    )

    return yield* Schema.decodeUnknownEffect(Schema.Array(ApplicationChange))(
      rows.map(({ userAccountId, capability, method, path, createdAt }) => ({
        userAccountId,
        capability,
        method,
        path,
        at: createdAt.toISOString(),
      })),
    )
  })

  const changes = Effect.fn("ApplicationConsentService.changes")(function* (
    input: Schema.Codec.Encoded<typeof ApplicationConsentInput>,
  ) {
    const { tenantId, applicationId } = yield* authorized(
      ApplicationConsentInput,
      AuthorizationCapabilities.tenantMembershipRead,
    )(input)

    return yield* readChanges(tenantId, applicationId)
  })

  const changesForMe = Effect.fn("ApplicationConsentService.changesForMe")(function* (
    input: Schema.Codec.Encoded<typeof ApplicationConsentInput>,
  ) {
    const { principal, tenantId, applicationId } = yield* asPerson(ApplicationConsentInput)(input)

    return yield* readChanges(tenantId, applicationId, principal.userAccountId)
  })

  return {
    list,
    agree,
    end,
    people,
    changes,
    changesForMe,
  } satisfies ApplicationConsentService
})

export const ApplicationConsentsLive = Layer.effect(
  ApplicationConsentService,
  makeApplicationConsentService,
)
