import { and, asc, eq, isNull, notInArray, type SQL, sql } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  applicationCapabilities,
  applicationLimits,
  applications,
  dutyRules,
} from "../../../../db/schema/authorization.ts"
import { Database, isDatabaseConstraint, omitUndefined, uuidv7 } from "../../../foundation/mod.ts"
import { isOfferedToApplications } from "./application-capabilities.ts"
import {
  Application,
  type ApplicationManifest,
  ApplicationService,
  type ApproveApplicationPayload,
  ChangeApplicationInput,
  InstallApplicationInput,
  ListApplicationsInput,
  RemoveApplicationInput,
} from "./application-contract.ts"
import { ApplicationEvents } from "./application-events.ts"
import { ApplicationReportRules } from "./application-reports.ts"
import {
  AuthorizationCapabilities,
  CapabilityDefinitions,
  getCapabilityDefinition,
  tenantOnlyCapabilities,
} from "./capabilities.ts"
import { AuthorizationService, type Capability } from "./contract.ts"
import { lockAccess } from "./duty-conflicts.ts"
import {
  ApplicationAlreadyInstalled,
  ApplicationNotFound,
  ApplicationRefused,
  DutyConflictOpen,
  GrantLegalEntityNotFound,
} from "./errors.ts"
import { GrantLegalEntities } from "./role-contract.ts"
import { changeRule } from "./rule-change.ts"
import { scopedCommand } from "./scoped-command.ts"

type Approval = typeof ApproveApplicationPayload.Type

const reservedNames = new Set(CapabilityDefinitions.map(({ owner }) => owner))

const scopesOf = ({ manifest, approvedScopes }: Approval) => [
  ...new Set([...manifest.scopes, ...approvedScopes]),
]

/** What it may do only for a person who agreed. */
const scopesForPeople = ({ manifest }: Approval) => manifest.forPeople?.scopes ?? []

export const makeApplicationService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const legalEntities = yield* GrantLegalEntities
  const { offered, sending } = yield* ApplicationEvents
  const rules = yield* ApplicationReportRules
  const authorized = scopedCommand(authorization)

  /** The applications of a tenant; one when an id is given. */
  const read = Effect.fnUntraced(function* (tenantId: string, applicationId?: string) {
    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(applications)
          .where(
            and(
              eq(applications.tenantId, tenantId),
              applicationId === undefined ? undefined : eq(applications.id, applicationId),
            ),
          )
          .orderBy(asc(applications.id)),
      "authorization.application.list",
    )

    const held = yield* database.query(
      (db) =>
        db
          .select()
          .from(applicationCapabilities)
          .where(
            and(
              eq(applicationCapabilities.tenantId, tenantId),
              applicationId === undefined
                ? undefined
                : eq(applicationCapabilities.applicationId, applicationId),
            ),
          )
          .orderBy(asc(applicationCapabilities.capability), asc(applicationCapabilities.id)),
      "authorization.application.capabilities",
    )

    const limits = yield* database.query(
      (db) =>
        db
          .select()
          .from(applicationLimits)
          .where(
            and(
              eq(applicationLimits.tenantId, tenantId),
              applicationId === undefined
                ? undefined
                : eq(applicationLimits.applicationId, applicationId),
            ),
          )
          .orderBy(asc(applicationLimits.capability)),
      "authorization.application.limits",
    )

    const byApplication = Map.groupBy(held, (row) => row.applicationId)
    const limitsOf = Map.groupBy(limits, (row) => row.applicationId)

    return yield* Schema.decodeUnknownEffect(Schema.Array(Application))(
      rows.map((row) => {
        const places = byApplication.get(row.id) ?? []
        const entities = places.flatMap((place) => place.legalEntityId ?? [])
        const own = places.filter(({ forPeople }) => !forPeople)
        const forPeople = places.filter((place) => place.forPeople)

        return {
          id: row.id,
          manifest: row.manifest,
          capabilities: [...Map.groupBy(own, (place) => place.capability)].map(
            ([capability, uses]) => ({
              capability,
              lastUsedOn:
                uses
                  .flatMap((use) => use.lastUsedOn ?? [])
                  .toSorted()
                  .at(-1) ?? null,
            }),
          ),
          forPeople: [...new Set(forPeople.map(({ capability }) => capability))],
          limits: (limitsOf.get(row.id) ?? []).map(({ capability, perDay, until }) => ({
            capability,
            ...omitUndefined({ perDay: perDay ?? undefined, until: until ?? undefined }),
          })),
          legalEntityIds: entities.length === 0 ? null : [...new Set(entities)],
          installedBy: row.installedBy,
          installedAt: row.createdAt.toISOString(),
          removedAt: row.removedAt?.toISOString() ?? null,
          removedBy: row.removedBy,
        }
      }),
    )
  })

  /** What counts for an application, as its history keeps it; null when it is not installed. */
  const approvalOf = (tenantId: string, applicationId: string) =>
    Effect.map(read(tenantId, applicationId), ([found]) =>
      found === undefined || found.removedAt !== null
        ? null
        : {
            applicationId,
            manifest: found.manifest,
            capabilities: found.capabilities.map(({ capability }) => capability),
            forPeople: found.forPeople,
            limits: found.limits,
            legalEntityIds: found.legalEntityIds,
          },
    )

  /** The name is the subject, so the history of an application goes on when it is installed again. */
  const ruleOf = (tenantId: string, applicationId: string, name: string, changedBy: string) => ({
    tenantId,
    changedBy,
    rule: "authorization.application",
    subject: name,
    read: approvalOf(tenantId, applicationId),
  })

  /** An event tells that something exists, so an application asks to read that too. */
  const requireHearable = Effect.fnUntraced(function* (
    tenantId: string,
    { scopes, optionalScopes = [], listens = [] }: ApplicationManifest,
  ) {
    if (listens.length === 0) return

    const reads = new Map(offered.map(({ name, read }) => [name, read]))
    const asked = new Set([...scopes, ...optionalScopes])

    const refuse = (
      reason: ApplicationRefused["reason"],
      events: Array<string>,
      capabilities: Array<Capability>,
    ) => Effect.fail(new ApplicationRefused({ tenantId, reason, events, capabilities }))

    if (!sending) return yield* refuse("ApplicationEventsNotSent", [...listens], [])

    const unknown = listens.filter((event) => !reads.has(event))

    if (unknown.length > 0) return yield* refuse("ApplicationEventNotOffered", unknown, [])

    const unread = listens.filter((event) => !asked.has(reads.get(event)!))

    if (unread.length > 0) {
      return yield* refuse("ApplicationEventNeedsScope", unread, [
        ...new Set(unread.map((event) => reads.get(event)!)),
      ])
    }
  })

  /** A report shows beside what it is about, so an application asks to read that too. */
  const requireReportable = Effect.fnUntraced(function* (
    tenantId: string,
    { scopes, optionalScopes = [], reports = [] }: ApplicationManifest,
  ) {
    if (reports.length === 0) return

    const asked = new Set([...scopes, ...optionalScopes])
    const things = [...new Set(reports.flatMap(({ about }) => about))]
    const flows = [...new Set(reports.map(({ flow }) => flow))]

    const unknown = [
      ...things.filter((type) => !rules.about.has(type)),
      ...flows.filter((flow) => !rules.flows.includes(flow)),
    ]

    const needed = [rules.record, ...things.flatMap((type) => rules.about.get(type) ?? [])]
    const missing = [...new Set(needed)].filter((capability) => !asked.has(capability))

    if (unknown.length > 0) {
      return yield* Effect.fail(
        new ApplicationRefused({
          tenantId,
          reason: "ApplicationReportNotOffered",
          capabilities: [],
          reports: unknown,
        }),
      )
    }

    if (missing.length > 0) {
      return yield* Effect.fail(
        new ApplicationRefused({
          tenantId,
          reason: "ApplicationReportNeedsScope",
          capabilities: missing,
        }),
      )
    }
  })

  /** A limit is for what it may do, and a number for each day only for what is counted (ADR-0316). */
  const requireLimitable = Effect.fnUntraced(function* (tenantId: string, approval: Approval) {
    const { limits = [] } = approval
    const held = new Set([...scopesOf(approval), ...scopesForPeople(approval)])
    const today = new Date(yield* Clock.currentTimeMillis).toISOString().slice(0, 10)

    const refused = [
      {
        reason: "ApplicationLimitNeedsScope" as const,
        of: limits.filter(({ capability }) => !held.has(capability)),
      },
      {
        reason: "ApplicationLimitCountsChanges" as const,
        of: limits.filter(
          ({ capability, perDay }) =>
            perDay !== undefined && getCapabilityDefinition(capability)?.verb === "read",
        ),
      },
      {
        reason: "ApplicationLimitInPast" as const,
        of: limits.filter(({ until }) => until !== undefined && until < today),
      },
    ].find(({ of }) => of.length > 0)

    if (refused !== undefined) {
      return yield* Effect.fail(
        new ApplicationRefused({
          tenantId,
          reason: refused.reason,
          capabilities: refused.of.map(({ capability }) => capability),
        }),
      )
    }
  })

  const requireHoldable = Effect.fnUntraced(function* (tenantId: string, approval: Approval) {
    const { manifest, approvedScopes, legalEntityIds } = approval
    const scopes = [...new Set([...scopesOf(approval), ...scopesForPeople(approval)])]
    const optional = new Set(manifest.optionalScopes)

    const refuse = (reason: ApplicationRefused["reason"], capabilities: Array<Capability>) =>
      capabilities.length === 0
        ? Effect.void
        : Effect.fail(new ApplicationRefused({ tenantId, reason, capabilities }))

    if (reservedNames.has(manifest.id)) {
      return yield* Effect.fail(
        new ApplicationRefused({ tenantId, reason: "ApplicationNameReserved", capabilities: [] }),
      )
    }

    yield* refuse(
      "ApplicationScopeNotAsked",
      approvedScopes.filter((capability) => !optional.has(capability)),
    )
    yield* refuse(
      "ApplicationScopeNotOffered",
      scopes.filter((capability) => !isOfferedToApplications(capability)),
    )

    yield* requireHearable(tenantId, manifest)
    yield* requireReportable(tenantId, manifest)
    yield* requireLimitable(tenantId, approval)

    if (legalEntityIds === null) return

    yield* refuse("ApplicationScopeCannotBeLimited", tenantOnlyCapabilities(scopes))

    for (const legalEntityId of legalEntityIds) {
      if (!(yield* legalEntities.exists(tenantId, legalEntityId))) {
        return yield* Effect.fail(new GrantLegalEntityNotFound({ tenantId, legalEntityId }))
      }
    }
  })

  /** An application keeps no two duties that a rule keeps apart, and no exception is made for one. */
  const requireSeparateDuties = Effect.fnUntraced(function* (
    tenantId: string,
    applicationId: string,
    scopes: ReadonlyArray<string>,
  ) {
    const rules = yield* database.query(
      (db) =>
        db
          .select()
          .from(dutyRules)
          .where(and(eq(dutyRules.tenantId, tenantId), isNull(dutyRules.removedAt))),
      "authorization.application.duty_rules",
    )

    const broken = rules.filter(
      (rule) => scopes.includes(rule.firstCapability) && scopes.includes(rule.secondCapability),
    )

    if (broken.length > 0) {
      return yield* Effect.fail(
        new DutyConflictOpen({
          tenantId,
          conflicts: broken.map(({ id, risk }) => ({
            ruleId: id,
            risk,
            userAccountId: applicationId,
            legalEntityId: null,
            warehouseId: null,
          })),
        }),
      )
    }
  })

  /** Makes what the application may do exactly what was approved; what stays keeps its last use. */
  const writeCapabilities = Effect.fnUntraced(function* (
    tenantId: string,
    applicationId: string,
    approval: Approval,
  ) {
    const scopes = scopesOf(approval)
    yield* lockAccess(database, tenantId)
    yield* requireSeparateDuties(tenantId, applicationId, scopes)

    // What it does for a person has no clash of its own: it never goes further than that person may.
    const all = [
      ...scopes.map((capability) => ({ capability, forPeople: false })),
      ...scopesForPeople(approval).map((capability) => ({ capability, forPeople: true })),
    ]

    const rows = all.flatMap((scope) =>
      (approval.legalEntityIds ?? [null]).map((legalEntityId) => ({
        ...scope,
        tenantId,
        applicationId,
        legalEntityId,
      })),
    )

    const kept = yield* database.query(
      (db) =>
        db
          .insert(applicationCapabilities)
          .values(rows)
          .onConflictDoUpdate({
            target: [
              applicationCapabilities.tenantId,
              applicationCapabilities.applicationId,
              applicationCapabilities.capability,
              applicationCapabilities.legalEntityId,
              applicationCapabilities.forPeople,
            ],
            set: { capability: sql`excluded.capability` },
          })
          .returning({ id: applicationCapabilities.id }),
      "authorization.application.capabilities.keep",
    )

    yield* database.query(
      (db) =>
        db.delete(applicationCapabilities).where(
          and(
            eq(applicationCapabilities.tenantId, tenantId),
            eq(applicationCapabilities.applicationId, applicationId),
            notInArray(
              applicationCapabilities.id,
              kept.map(({ id }) => id),
            ),
          ),
        ),
      "authorization.application.capabilities.end",
    )
  })

  /** Makes its limits exactly what was approved; what it did today still counts. */
  const writeLimits = Effect.fnUntraced(function* (
    tenantId: string,
    applicationId: string,
    { limits = [] }: Approval,
  ) {
    yield* database.query(
      (db) =>
        db.delete(applicationLimits).where(
          and(
            eq(applicationLimits.tenantId, tenantId),
            eq(applicationLimits.applicationId, applicationId),
            notInArray(
              applicationLimits.capability,
              limits.map(({ capability }) => capability),
            ),
          ),
        ),
      "authorization.application.limits.end",
    )

    if (limits.length === 0) return

    yield* database.query(
      (db) =>
        db
          .insert(applicationLimits)
          .values(
            limits.map(({ capability, perDay, until }) => ({
              tenantId,
              applicationId,
              capability,
              perDay: perDay ?? null,
              until: until ?? null,
            })),
          )
          .onConflictDoUpdate({
            target: [
              applicationLimits.tenantId,
              applicationLimits.applicationId,
              applicationLimits.capability,
            ],
            set: { perDay: sql`excluded.per_day`, until: sql`excluded.until` },
          }),
      "authorization.application.limits.keep",
    )
  })

  const writeApproval = (tenantId: string, applicationId: string, approval: Approval) =>
    Effect.andThen(
      writeCapabilities(tenantId, applicationId, approval),
      writeLimits(tenantId, applicationId, approval),
    )

  const list = Effect.fn("ApplicationService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListApplicationsInput>,
  ) {
    const { tenantId } = yield* authorized(
      ListApplicationsInput,
      AuthorizationCapabilities.tenantMembershipRead,
    )(input)

    return yield* read(tenantId)
  })

  const install = Effect.fn("ApplicationService.install")(function* (
    input: Schema.Codec.Encoded<typeof InstallApplicationInput>,
  ) {
    const decoded = yield* authorized(
      InstallApplicationInput,
      AuthorizationCapabilities.capabilityGrant,
    )(input)

    const { principal, tenantId, manifest } = decoded
    const applicationId = uuidv7()
    yield* requireHoldable(tenantId, decoded)

    const insert = database
      .query(
        (db) =>
          db.insert(applications).values({
            id: applicationId,
            tenantId,
            name: manifest.id,
            manifest,
            installedBy: principal.userAccountId,
          }),
        "authorization.application.install",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "applications_name_key")
            ? new ApplicationAlreadyInstalled({ tenantId, name: manifest.id })
            : error,
        ),
      )

    yield* changeRule(database, {
      ...ruleOf(tenantId, applicationId, manifest.id, principal.userAccountId),
      note: decoded,
      write: Effect.andThen(insert, writeApproval(tenantId, applicationId, decoded)),
    })

    return (yield* read(tenantId, applicationId))[0]!
  })

  const thisOne = (tenantId: string, applicationId: string) =>
    and(
      eq(applications.tenantId, tenantId),
      eq(applications.id, applicationId),
      isNull(applications.removedAt),
    )

  /** The name of an application that is installed now. */
  const nameOf = Effect.fnUntraced(function* (tenantId: string, applicationId: string) {
    const [found] = yield* database.query(
      (db) =>
        db
          .select({ name: applications.name })
          .from(applications)
          .where(thisOne(tenantId, applicationId)),
      "authorization.application.name",
    )

    return found?.name ?? (yield* Effect.fail(new ApplicationNotFound({ tenantId, applicationId })))
  })

  /** Writes to an application that is still installed, or finds none. */
  const write = Effect.fnUntraced(function* (
    tenantId: string,
    applicationId: string,
    values:
      | { readonly manifest: ApplicationManifest }
      | { readonly removedAt: SQL; readonly removedBy: string },
  ) {
    const rows = yield* database.query(
      (db) =>
        db
          .update(applications)
          .set(values)
          .where(thisOne(tenantId, applicationId))
          .returning({ id: applications.id }),
      "authorization.application.write",
    )

    if (rows.length === 0) {
      return yield* Effect.fail(new ApplicationNotFound({ tenantId, applicationId }))
    }
  })

  const change = Effect.fn("ApplicationService.change")(function* (
    input: Schema.Codec.Encoded<typeof ChangeApplicationInput>,
  ) {
    const decoded = yield* authorized(
      ChangeApplicationInput,
      AuthorizationCapabilities.capabilityGrant,
    )(input)

    const { principal, tenantId, applicationId, manifest } = decoded
    const name = yield* nameOf(tenantId, applicationId)

    // A manifest of another application is another application.
    if (manifest.id !== name) {
      return yield* Effect.fail(new ApplicationNotFound({ tenantId, applicationId }))
    }

    yield* requireHoldable(tenantId, decoded)

    yield* changeRule(database, {
      ...ruleOf(tenantId, applicationId, name, principal.userAccountId),
      note: decoded,
      write: Effect.andThen(
        write(tenantId, applicationId, { manifest }),
        writeApproval(tenantId, applicationId, decoded),
      ),
    })

    return (yield* read(tenantId, applicationId))[0]!
  })

  const remove = Effect.fn("ApplicationService.remove")(function* (
    input: Schema.Codec.Encoded<typeof RemoveApplicationInput>,
  ) {
    const { principal, tenantId, applicationId, ...note } = yield* authorized(
      RemoveApplicationInput,
      AuthorizationCapabilities.capabilityGrant,
    )(input)

    const name = yield* nameOf(tenantId, applicationId)

    yield* changeRule(database, {
      ...ruleOf(tenantId, applicationId, name, principal.userAccountId),
      note,
      write: write(tenantId, applicationId, {
        removedAt: sql`now()`,
        removedBy: principal.userAccountId,
      }),
    })
  })

  return { list, install, change, remove } satisfies ApplicationService
})

export const ApplicationsLive = Layer.effect(ApplicationService, makeApplicationService)
