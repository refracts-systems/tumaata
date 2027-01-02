import { rename, writeFile } from "node:fs/promises"

import * as Effect from "effect/Effect"

import { ApprovalCapabilities } from "../../../framework/modules/approvals/mod.ts"
import {
  AuthorizationCapabilities,
  AuthorizationService,
  CapabilityAlreadyGranted,
  type CapabilityType,
  TenantMembershipNotFound,
} from "../../../framework/modules/authorization/mod.ts"
import {
  UserAccountAlreadyExists,
  UserAccountService,
} from "../../../framework/modules/identity/mod.ts"
import { AccountingCapabilities } from "../../modules/accounting/mod.ts"
import { ApplicationReportsCapabilities } from "../../modules/application_reports/mod.ts"
import { BillingCapabilities } from "../../modules/billing/mod.ts"
import { CommunicationCapabilities } from "../../modules/communication/mod.ts"
import { InventoryCapabilities } from "../../modules/inventory/mod.ts"
import { PartyCapabilities } from "../../modules/party/mod.ts"
import { ProcurementCapabilities } from "../../modules/procurement/mod.ts"
import { SalesCapabilities } from "../../modules/sales/mod.ts"
import { SettlementCapabilities } from "../../modules/settlement/mod.ts"
import { SituationsCapabilities } from "../../modules/situations/mod.ts"
import { extensionSituationsCapabilities } from "../extensions.ts"

/**
 * What the situations worker needs. It changes only situations and quotations. An owner that shows
 * open work only to the people who decide it asks for their capability, also for reading.
 */
const situationsCapabilities: ReadonlyArray<CapabilityType> = [
  SituationsCapabilities.situationDetect,
  ApplicationReportsCapabilities.reportRead,
  SalesCapabilities.quotationDecide,
  AccountingCapabilities.legalEntityRead,
  ApprovalCapabilities.requestRead,
  BillingCapabilities.documentRead,
  CommunicationCapabilities.reminderRead,
  InventoryCapabilities.stockRead,
  ProcurementCapabilities.purchaseOrderRead,
  SalesCapabilities.orderRead,
  SettlementCapabilities.reportRead,
  AuthorizationCapabilities.accessReviewDecide,
  AuthorizationCapabilities.dutyRuleRead,
  AuthorizationCapabilities.emergencyGrant,
  AuthorizationCapabilities.emergencyReview,
  AuthorizationCapabilities.emergencySignInReview,
  AuthorizationCapabilities.roleAssign,
  AuthorizationCapabilities.signInHistoryRead,
  AuthorizationCapabilities.upkeepRead,
  ...extensionSituationsCapabilities,
]

const emailCapabilities: ReadonlyArray<CapabilityType> = [
  CommunicationCapabilities.communicationSend,
  ProcurementCapabilities.purchaseOrderRead,
  SettlementCapabilities.reportRead,
  BillingCapabilities.documentRead,
  AccountingCapabilities.legalEntityRead,
  PartyCapabilities.partyRead,
]

export const findOrCreateAccount = (rawEmail: string) =>
  Effect.gen(function* () {
    const users = yield* UserAccountService
    const email = rawEmail.trim().toLowerCase()

    const find = Effect.map(users.list(), (accounts) =>
      accounts.find((account) => account.email === email),
    )

    const existing = yield* find

    if (existing !== undefined) return existing

    return yield* users.create({ email }).pipe(
      Effect.catch((error) =>
        error instanceof UserAccountAlreadyExists ? find : Effect.fail(error),
      ),
      Effect.flatMap((account) =>
        account === undefined
          ? Effect.fail(new Error("bootstrap account disappeared"))
          : Effect.succeed(account),
      ),
    )
  })

/** Makes the account an active member that has at least these capabilities in the whole tenant. */
export const ensureMember = (
  member: { readonly userAccountId: string; readonly tenantId: string },
  capabilities: ReadonlyArray<CapabilityType>,
) =>
  Effect.gen(function* () {
    const authorization = yield* AuthorizationService

    const existing = yield* authorization
      .getMember(member)
      .pipe(
        Effect.catch((error) =>
          error instanceof TenantMembershipNotFound
            ? Effect.succeed(undefined)
            : Effect.fail(error),
        ),
      )

    if (existing === undefined) {
      yield* authorization.addMember(member)
    } else if (existing.status === "suspended") {
      yield* authorization.activateMember(member)
    }

    const grants = yield* authorization.listDirectGrants(member)

    for (const capability of capabilities) {
      if (grants.some((grant) => grant.capability === capability)) continue
      yield* authorization
        .grant({ ...member, capability })
        .pipe(
          Effect.catch((error) =>
            error instanceof CapabilityAlreadyGranted ? Effect.void : Effect.fail(error),
          ),
        )
    }
  })

/**
 * Gives the situations and e-mail workers of a tenant an account each. Nobody can sign in with one: no
 * identity of a provider is bound to it, and `.invalid` never receives mail.
 */
export const provisionWorkerAccounts = Effect.fn("Bootstrap.workerAccounts")(function* (tenant: {
  readonly id: string
  readonly slug: string
}) {
  const provision = (name: string, capabilities: ReadonlyArray<CapabilityType>) =>
    Effect.gen(function* () {
      const account = yield* findOrCreateAccount(`${name}@${tenant.slug}.invalid`)

      yield* ensureMember({ userAccountId: account.id, tenantId: tenant.id }, capabilities)

      return account.id
    })

  return {
    WORKER_TENANT_ID: tenant.id,
    SITUATIONS_SWEEP_USER_ID: yield* provision("situations-worker", situationsCapabilities),
    TUMAATA_EMAIL_WORKER_USER_ID: yield* provision("email-worker", emailCapabilities),
  }
})

/** Writes settings for a shell to read. A reader never sees half a file. They hold ids, no secret. */
export const writeWorkerSettings = (path: string, settings: Readonly<Record<string, string>>) =>
  Effect.promise(async () => {
    const lines = Object.entries(settings).map(([name, value]) => `${name}=${value}\n`)

    await writeFile(`${path}.partial`, lines.join(""))
    await rename(`${path}.partial`, path)
  })
