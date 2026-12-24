import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { omitUndefined } from "../../../foundation/mod.ts"
import { AuthorizationCapabilities, CapabilityIds } from "./capabilities.ts"
import {
  AddTenantMembershipInput,
  CapabilityHoldersInput,
  AuthorizationDecision,
  AuthorizationInput,
  AuthorizationService,
  type DirectCapabilityGrant,
  GrantCapabilityInput,
  ListAccessibleTenantsInput,
  ListTenantMembershipsInput,
  TenantMembership,
  TenantMembershipInput,
} from "./contract.ts"
import {
  AuthorizationDenied,
  CapabilityAlreadyGranted,
  TenantMembershipAlreadyExists,
  TenantMembershipNotActive,
  TenantMembershipNotFound,
} from "./errors.ts"
import { requireSoleAdministrator } from "./self-grant.ts"
import { membershipKey } from "./store.ts"

export const makeMemoryAuthorizationService = (
  initialGrants: ReadonlyArray<Schema.Schema.Type<typeof GrantCapabilityInput>> = [],
): AuthorizationService => {
  const membershipsStore = new Map<string, TenantMembership>()
  /** Who gave each grant, when it is known. */
  const grants = new Map<string, string | undefined>()

  for (const grant of initialGrants) {
    const key = membershipKey(grant.userAccountId, grant.tenantId)
    membershipsStore.set(key, { ...grant, status: "active" })
    grants.set(`${key}:${grant.capability}`, undefined)
  }

  const member = (input: Schema.Schema.Type<typeof TenantMembershipInput>) => {
    const found = membershipsStore.get(membershipKey(input.userAccountId, input.tenantId))

    return found === undefined
      ? Effect.fail(new TenantMembershipNotFound(input))
      : Effect.succeed(found)
  }

  const authorize = Effect.fn("AuthorizationService.authorize")(
    (input: Schema.Codec.Encoded<typeof AuthorizationInput>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(AuthorizationInput)(input)

        const current = membershipsStore.get(
          membershipKey(decoded.principal.userAccountId, decoded.tenantId),
        )

        const key = `${membershipKey(
          decoded.principal.userAccountId,
          decoded.tenantId,
        )}:${decoded.capability}`

        if (current?.status !== "active" || !grants.has(key)) {
          return yield* Effect.fail(
            new AuthorizationDenied({
              tenantId: decoded.tenantId,
              capability: decoded.capability,
            }),
          )
        }

        return {
          allowed: true as const,
          tenantId: decoded.tenantId,
          capability: decoded.capability,
          grant: "membership" as const,
        } satisfies Schema.Schema.Type<typeof AuthorizationDecision>
      }),
  )

  return {
    authorize,
    legalEntityReach: (input) => authorize(input).pipe(Effect.as("tenant" as const)),
    warehouseReach: (input) => authorize(input).pipe(Effect.as("tenant" as const)),
    addMember: Effect.fn("AuthorizationService.addMember")(
      (input: Schema.Codec.Encoded<typeof AddTenantMembershipInput>) =>
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(AddTenantMembershipInput)(input)
          const key = membershipKey(decoded.userAccountId, decoded.tenantId)

          if (membershipsStore.has(key)) {
            return yield* Effect.fail(new TenantMembershipAlreadyExists(decoded))
          }

          const created = { ...decoded, status: "active" as const }
          membershipsStore.set(key, created)

          return created
        }),
    ),
    getMember: Effect.fn("AuthorizationService.getMember")(
      (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) =>
        Schema.decodeUnknownEffect(TenantMembershipInput)(input).pipe(Effect.flatMap(member)),
    ),
    listMembers: Effect.fn("AuthorizationService.listMembers")(
      (input: Schema.Codec.Encoded<typeof ListTenantMembershipsInput>) =>
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(ListTenantMembershipsInput)(input)

          return [...membershipsStore.values()]
            .filter(
              (member) =>
                member.tenantId === decoded.tenantId &&
                (decoded.search === undefined ||
                  member.userAccountId
                    .toLocaleLowerCase()
                    .includes(decoded.search.toLocaleLowerCase())) &&
                (decoded.status === undefined || member.status === decoded.status) &&
                (decoded.userAccountIds === undefined ||
                  decoded.userAccountIds.includes(member.userAccountId)),
            )
            .sort((left, right) => left.userAccountId.localeCompare(right.userAccountId))
            .slice(0, decoded.limit ?? 200)
        }),
    ),
    listAccessibleTenants: Effect.fn("AuthorizationService.listAccessibleTenants")(
      (input: Schema.Codec.Encoded<typeof ListAccessibleTenantsInput>) =>
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(ListAccessibleTenantsInput)(input)

          return [...membershipsStore.values()]
            .filter(
              (member) =>
                member.userAccountId === decoded.userAccountId && member.status === "active",
            )
            .sort((left, right) => left.tenantId.localeCompare(right.tenantId))
        }),
    ),
    listActiveMemberIds: Effect.fn("AuthorizationService.listActiveMemberIds")((tenantId: string) =>
      Effect.sync(() =>
        [...membershipsStore.values()]
          .flatMap((found) =>
            found.tenantId === tenantId && found.status === "active" ? [found.userAccountId] : [],
          )
          .toSorted(),
      ),
    ),
    // Teams live in PostgreSQL only.
    listTeamMemberIds: () => Effect.succeed(null),
    listCapabilityHolders: Effect.fn("AuthorizationService.listCapabilityHolders")(
      (input: Schema.Codec.Encoded<typeof CapabilityHoldersInput>) =>
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(CapabilityHoldersInput)(input)

          return holdersOf(decoded)
        }),
    ),
    listEffectiveCapabilities: Effect.fn("AuthorizationService.listEffectiveCapabilities")(
      (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) =>
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(TenantMembershipInput)(input)
          const key = membershipKey(decoded.userAccountId, decoded.tenantId)

          const tenant =
            membershipsStore.get(key)?.status === "active"
              ? CapabilityIds.filter((capability) => grants.has(`${key}:${capability}`)).toSorted()
              : []

          return { tenant, legalEntities: [], warehouses: [] }
        }),
    ),
    listDirectGrants: Effect.fn("AuthorizationService.listDirectGrants")(
      (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) =>
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(TenantMembershipInput)(input)
          yield* member(decoded)
          const prefix = `${membershipKey(decoded.userAccountId, decoded.tenantId)}:`

          return grants
            .entries()
            .filter(([grant]) => grant.startsWith(prefix))
            .map(([grant, grantedBy]): DirectCapabilityGrant => ({
              ...decoded,
              // SAFETY: grants are stored only as the prefix followed by a decoded capability.
              capability: grant.slice(prefix.length) as DirectCapabilityGrant["capability"],
              scope: "tenant",
              ...omitUndefined({ grantedBy }),
            }))
            .toArray()
            .sort((left, right) => left.capability.localeCompare(right.capability))
        }),
    ),
    suspendMember: Effect.fn("AuthorizationService.suspendMember")(
      (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) =>
        updateMember(input, "suspended"),
    ),
    activateMember: Effect.fn("AuthorizationService.activateMember")(
      (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) => updateMember(input, "active"),
    ),
    removeMember: Effect.fn("AuthorizationService.removeMember")(
      (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) =>
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(TenantMembershipInput)(input)
          const key = membershipKey(decoded.userAccountId, decoded.tenantId)

          if (!membershipsStore.delete(key)) {
            return yield* Effect.fail(new TenantMembershipNotFound(decoded))
          }

          for (const grant of grants.keys()) if (grant.startsWith(`${key}:`)) grants.delete(grant)
        }),
    ),
    grant: Effect.fn("AuthorizationService.grant")(
      (input: Schema.Codec.Encoded<typeof GrantCapabilityInput>) =>
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(GrantCapabilityInput)(input)
          const current = yield* member(decoded)

          if (current.status !== "active") {
            return yield* Effect.fail(
              new TenantMembershipNotActive({
                userAccountId: decoded.userAccountId,
                tenantId: decoded.tenantId,
              }),
            )
          }

          if (decoded.grantedBy === decoded.userAccountId) {
            yield* requireSoleAdministrator(
              decoded,
              holdersOf({
                tenantId: decoded.tenantId,
                capability: AuthorizationCapabilities.capabilityGrant,
              }),
            )
          }

          const key = `${membershipKey(
            decoded.userAccountId,
            decoded.tenantId,
          )}:${decoded.capability}`

          if (grants.has(key)) return yield* Effect.fail(new CapabilityAlreadyGranted(decoded))
          grants.set(key, decoded.grantedBy)
        }),
    ),
  }

  function holdersOf({
    tenantId,
    capability,
  }: Schema.Schema.Type<typeof CapabilityHoldersInput>): ReadonlyArray<string> {
    return [...membershipsStore.values()]
      .flatMap((found) =>
        found.tenantId === tenantId &&
        found.status === "active" &&
        grants.has(`${membershipKey(found.userAccountId, found.tenantId)}:${capability}`)
          ? [found.userAccountId]
          : [],
      )
      .toSorted()
  }

  function updateMember(
    input: Schema.Codec.Encoded<typeof TenantMembershipInput>,
    status: "active" | "suspended",
  ) {
    return Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(TenantMembershipInput)(input)
      const current = yield* member(decoded)
      const updated = { ...current, status }
      membershipsStore.set(membershipKey(decoded.userAccountId, decoded.tenantId), updated)

      return updated
    })
  }
}
