import { and, eq, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import { dutyRules, roles } from "../../../../db/schema/authorization.ts"
import { Database, omitUndefined } from "../../../foundation/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { RoleTemplateAdditionInvalid, RoleTemplateNotFound } from "./errors.ts"
import { RoleService } from "./role-contract.ts"
import {
  capabilitiesOf,
  compareWithTemplate,
  RoleTemplates,
  SuggestedDutyPairs,
} from "./role-templates.ts"
import { scopedCommand } from "./scoped-command.ts"
import {
  AcceptRoleTemplateInput,
  CopyRoleTemplateInput,
  type RoleTemplateDifference,
  RoleTemplateService,
  TemplatedRoleInput,
  TemplateScopeInput,
} from "./template-contract.ts"

type RoleKey = Pick<Schema.Schema.Type<typeof TemplatedRoleInput>, "tenantId" | "roleId">

export const makeRoleTemplateService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const roleService = yield* RoleService
  const authorized = scopedCommand(authorization)

  const requireTemplate = (tenantId: string, key: string) => {
    const template = RoleTemplates.find((known) => known.key === key)

    return template === undefined
      ? Effect.fail(new RoleTemplateNotFound({ tenantId, template: key }))
      : Effect.succeed(template)
  }

  const setTemplate = ({ tenantId, roleId }: RoleKey, key: string, version: number) =>
    database.query(
      (db) =>
        db
          .update(roles)
          .set({ templateKey: key, templateVersion: version, updatedAt: sql`now()` })
          .where(and(eq(roles.tenantId, tenantId), eq(roles.id, roleId))),
      "authorization.role_template.set",
    )

  /** The copied role and how it differs; the caller has authorized the read. */
  const compare = Effect.fnUntraced(function* (
    decoded: Schema.Schema.Type<typeof TemplatedRoleInput>,
  ) {
    const { principal, tenantId, roleId } = decoded
    const role = (yield* roleService.list({ principal, tenantId })).find(({ id }) => id === roleId)

    if (role === undefined || role.template === null) {
      return yield* Effect.fail(new RoleTemplateNotFound({ tenantId, template: roleId }))
    }

    const template = yield* requireTemplate(tenantId, role.template.key)

    const difference = compareWithTemplate(
      { version: role.template.version, capabilities: role.capabilities },
      template,
    )

    return {
      role,
      difference: {
        roleId,
        template: template.key,
        fromVersion: role.template.version,
        toVersion: template.version,
        ...difference,
      } satisfies RoleTemplateDifference,
    }
  })

  const catalog = Effect.fn("RoleTemplateService.catalog")(function* (
    input: Schema.Codec.Encoded<typeof TemplateScopeInput>,
  ) {
    const { tenantId } = yield* authorized(
      TemplateScopeInput,
      AuthorizationCapabilities.roleRead,
    )(input)

    const rules = yield* database.query(
      (db) =>
        db
          .select({ first: dutyRules.firstCapability, second: dutyRules.secondCapability })
          .from(dutyRules)
          .where(and(eq(dutyRules.tenantId, tenantId), isNull(dutyRules.removedAt))),
      "authorization.role_template.rules",
    )

    return {
      templates: RoleTemplates.map((template) => ({
        key: template.key,
        version: template.version,
        scope: template.scope,
        capabilities: capabilitiesOf(template),
      })),
      dutyRules: SuggestedDutyPairs.map((pair) => ({
        ...pair,
        inUse: rules.some((rule) =>
          [pair.first, pair.second].every((id) => id === rule.first || id === rule.second),
        ),
      })),
    }
  })

  const copy = Effect.fn("RoleTemplateService.copy")(function* (
    input: Schema.Codec.Encoded<typeof CopyRoleTemplateInput>,
  ) {
    const decoded = yield* authorized(
      CopyRoleTemplateInput,
      AuthorizationCapabilities.roleConfigure,
    )(input)

    const { principal, tenantId, name, description } = decoded
    const template = yield* requireTemplate(tenantId, decoded.template)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const role = yield* roleService.create({
          principal,
          tenantId,
          name,
          ...omitUndefined({ description }),
          capabilities: capabilitiesOf(template),
        })

        const { key, version } = template
        yield* setTemplate({ tenantId, roleId: role.id }, key, version)

        return { ...role, template: { key, version } }
      }),
      "authorization.role_template.copy.atomic",
    )
  })

  const difference = Effect.fn("RoleTemplateService.difference")(function* (
    input: Schema.Codec.Encoded<typeof TemplatedRoleInput>,
  ) {
    const decoded = yield* authorized(TemplatedRoleInput, AuthorizationCapabilities.roleRead)(input)

    return (yield* compare(decoded)).difference
  })

  const accept = Effect.fn("RoleTemplateService.accept")(function* (
    input: Schema.Codec.Encoded<typeof AcceptRoleTemplateInput>,
  ) {
    const decoded = yield* authorized(
      AcceptRoleTemplateInput,
      AuthorizationCapabilities.roleConfigure,
    )(input)

    const { principal, tenantId, roleId, accept: accepted } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { role, difference: found } = yield* compare(decoded)
        const invalid = accepted.filter((id) => !found.added.includes(id))

        if (invalid.length > 0) {
          return yield* Effect.fail(
            new RoleTemplateAdditionInvalid({ tenantId, roleId, capabilities: invalid }),
          )
        }

        const updated =
          accepted.length === 0
            ? role
            : yield* roleService.update({
                principal,
                tenantId,
                roleId,
                capabilities: [...role.capabilities, ...accepted],
              })

        const template = { key: found.template, version: found.toVersion }
        yield* setTemplate(decoded, template.key, template.version)

        return { ...updated, template }
      }),
      "authorization.role_template.accept.atomic",
    )
  })

  return { catalog, copy, difference, accept } satisfies RoleTemplateService
})

export const RoleTemplatesLive = Layer.effect(RoleTemplateService, makeRoleTemplateService)
