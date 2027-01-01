import "../../../tooling/load-env.ts"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import postgres from "postgres"

import { omitUndefined } from "../../../framework/foundation/mod.ts"
import {
  AuthService,
  type Principal,
  type Tenant,
  TenantAlreadyExists,
} from "../../../framework/modules/auth/mod.ts"
import { UserAccountService } from "../../../framework/modules/identity/mod.ts"
import { asPostgresClient, validatePostgresVersion } from "../../../framework/platform/mod.ts"
import { isMain } from "../../../tooling/entrypoint.ts"
import { bootstrapCapabilities, bootstrapTenant } from "../api/bootstrap.ts"
import { readRuntimeConfiguration } from "../config.ts"
import { serviceLayers } from "../layers.ts"
import {
  ensureMember,
  findOrCreateAccount,
  provisionWorkerAccounts,
  writeWorkerSettings,
} from "./worker-accounts.ts"

const NonBlank = Schema.String.check(Schema.isPattern(/\S/))

const BootstrapEnvironment = Schema.Struct({
  email: NonBlank,
  tenantSlug: NonBlank,
  timezone: Schema.optionalKey(NonBlank),
  organizationName: NonBlank,
  branchName: NonBlank,
  branchTimezone: Schema.optionalKey(NonBlank),
  localTaxRegistration: Schema.optionalKey(NonBlank),
  dedicatedJournalCode: Schema.optionalKey(NonBlank),
  warehouseName: NonBlank,
  baseCurrency: NonBlank,
  fiscalYearStartMonth: Schema.Int,
  postingEnabled: Schema.Boolean,
  externalIssuer: Schema.optionalKey(NonBlank),
  externalSubject: Schema.optionalKey(NonBlank),
  workerSettingsFile: Schema.optionalKey(NonBlank),
})

type BootstrapEnvironment = Schema.Schema.Type<typeof BootstrapEnvironment>

const env = (name: string, fallback?: string) => process.env[name] ?? fallback

const readEnvironment = () =>
  Schema.decodeUnknownEffect(BootstrapEnvironment)(
    omitUndefined({
      email: env("TUMAATA_BOOTSTRAP_EMAIL", "admin@example.test"),
      tenantSlug: env("TUMAATA_BOOTSTRAP_TENANT_SLUG", "local"),
      timezone: env("TUMAATA_BOOTSTRAP_TIMEZONE", "UTC"),
      organizationName: env("TUMAATA_BOOTSTRAP_ORGANIZATION_NAME", "Local Organization"),
      branchName: env("TUMAATA_BOOTSTRAP_BRANCH_NAME", "Main Branch"),
      branchTimezone: env("TUMAATA_BOOTSTRAP_BRANCH_TIMEZONE", "UTC"),
      localTaxRegistration: env("TUMAATA_BOOTSTRAP_LOCAL_TAX_REGISTRATION"),
      dedicatedJournalCode: env("TUMAATA_BOOTSTRAP_DEDICATED_JOURNAL_CODE"),
      warehouseName: env("TUMAATA_BOOTSTRAP_WAREHOUSE_NAME", "Main Warehouse"),
      baseCurrency: env("TUMAATA_BOOTSTRAP_BASE_CURRENCY", "USD"),
      fiscalYearStartMonth: Number.parseInt(
        env("TUMAATA_BOOTSTRAP_FISCAL_YEAR_START_MONTH", "1")!,
        10,
      ),
      postingEnabled: env("TUMAATA_BOOTSTRAP_POSTING_ENABLED", "false") === "true",
      externalIssuer: env("TUMAATA_BOOTSTRAP_EXTERNAL_ISSUER"),
      externalSubject: env("TUMAATA_BOOTSTRAP_EXTERNAL_SUBJECT"),
      workerSettingsFile: env("TUMAATA_BOOTSTRAP_WORKER_SETTINGS"),
    }),
  )

const bindExternalSubject = (input: BootstrapEnvironment, userAccountId: string) =>
  Effect.gen(function* () {
    if (input.externalSubject === undefined) return
    const configuration = yield* readRuntimeConfiguration()

    const issuer =
      input.externalIssuer ??
      (configuration.authentication?.profile === "oidc"
        ? configuration.authentication.issuerUrl
        : undefined)

    if (issuer === undefined) {
      return yield* Effect.fail(new Error("TUMAATA_BOOTSTRAP_EXTERNAL_ISSUER is required"))
    }

    const users = yield* UserAccountService
    yield* users.bindExternalSubject({ issuer, subject: input.externalSubject, userAccountId })
  })

/** With a file to write, the workers of the tenant get their accounts, and the file says which. */
const provisionWorkers = (input: BootstrapEnvironment, tenant: Pick<Tenant, "id" | "slug">) =>
  input.workerSettingsFile === undefined
    ? Effect.void
    : Effect.flatMap(provisionWorkerAccounts(tenant), (settings) =>
        writeWorkerSettings(input.workerSettingsFile!, settings),
      )

const provision = (input: BootstrapEnvironment) =>
  Effect.gen(function* () {
    const auth = yield* AuthService
    const user = yield* findOrCreateAccount(input.email)
    yield* bindExternalSubject(input, user.id)

    const principal = {
      userAccountId: user.id,
      sessionId: `bootstrap:${input.tenantSlug}`,
    } satisfies Principal

    const existing = yield* auth.findTenantBySlug(input.tenantSlug)

    if (existing !== undefined) {
      yield* ensureMember({ userAccountId: user.id, tenantId: existing.id }, bootstrapCapabilities)
      yield* provisionWorkers(input, existing)
      console.log(`tumaata bootstrap already exists for tenant '${existing.slug}'.`)

      return
    }

    const result = yield* bootstrapTenant({
      principal,
      slug: input.tenantSlug,
      organizationName: input.organizationName,
      branchName: input.branchName,
      warehouseName: input.warehouseName,
      baseCurrency: input.baseCurrency,
      precision: 2,
      fiscalYearStartMonth: input.fiscalYearStartMonth,
      postingEnabled: input.postingEnabled,
      ...omitUndefined({
        timezone: input.timezone,
        branchTimezone: input.branchTimezone,
        localTaxRegistration: input.localTaxRegistration,
        dedicatedJournalCode: input.dedicatedJournalCode,
      }),
    }).pipe(
      Effect.catch((error) =>
        error instanceof TenantAlreadyExists ? Effect.succeed(undefined) : Effect.fail(error),
      ),
    )

    if (result === undefined) {
      const tenant = yield* auth.findTenantBySlug(input.tenantSlug)

      if (tenant !== undefined) {
        yield* ensureMember({ userAccountId: user.id, tenantId: tenant.id }, bootstrapCapabilities)
        yield* provisionWorkers(input, tenant)
      }

      console.log(`tumaata bootstrap already exists for tenant '${input.tenantSlug}'.`)
    } else {
      yield* provisionWorkers(input, result.tenant)
      console.log(`tumaata bootstrap provisioned tenant '${result.tenant.slug}' for ${user.email}.`)
    }
  })

const run = Effect.scoped(
  Effect.gen(function* () {
    const input = yield* readEnvironment()
    const configuration = yield* readRuntimeConfiguration()
    const url = process.env["DATABASE_URL"]

    if (url === undefined || url.trim() === "") {
      return yield* Effect.fail(new Error("DATABASE_URL is required"))
    }

    const client = postgres(url)
    yield* Effect.addFinalizer(() => Effect.promise(() => client.end()))
    yield* validatePostgresVersion(asPostgresClient(client))
    yield* Effect.provide(provision(input), serviceLayers(client, configuration))
  }),
)

if (isMain(import.meta.url)) {
  run.pipe(NodeRuntime.runMain)
}
