import * as Data from "effect/Data"
import type * as Effect from "effect/Effect"

import type { DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import type { TemplateAccount } from "./chart-templates.ts"
import type {
  AccountType,
  LedgerAccount,
  LedgerEntry,
  PostingRole,
  PostingRule,
} from "./general-ledger-contract.ts"
import type {
  AccountAlreadyExists,
  AccountingLegalEntityNotFound,
  AccountNotFound,
  PostingRuleProductNotFound,
  InvalidParentAccount,
} from "./errors.ts"

export type ResolvedLine =
  | {
      readonly role: PostingRole
      readonly productId?: string
      readonly debit: string
      readonly credit: string
    }
  | { readonly accountId: string; readonly debit: string; readonly credit: string }

export type PostEntryCommand = {
  readonly tenantId: string
  readonly legalEntityId: string
  readonly postingDate: string
  readonly reference: string
  readonly description: string | null
  readonly source: { readonly type: string; readonly id: string } | null
  readonly lines: ReadonlyArray<ResolvedLine>
  /** The entry must not touch the accounts these roles resolve to, checked in the posting transaction. */
  readonly controlRoles?: ReadonlyArray<PostingRole>
}

export type PostEntryOutcome = Data.TaggedEnum<{
  Posted: { readonly entry: LedgerEntry }
  ControlAccountLine: { readonly role: PostingRole; readonly accountId: string }
  NotConfigured: {}
  EngineActivated: {}
  PeriodNotOpen: {}
  RuleMissing: { readonly role: PostingRole }
  AccountMissing: {}
  IdempotencyConflict: {}
  MigrationSignedOff: {}
}>

export const PostEntryOutcome = Data.taggedEnum<PostEntryOutcome>()

export type AccountActivity = {
  readonly accountId: string
  readonly debit: string
  readonly credit: string
}

export type LedgerLineRow = {
  readonly entryId: string
  readonly number: string
  readonly postingDate: string
  readonly reference: string
  readonly description: string | null
  readonly debit: string
  readonly credit: string
}

export interface GeneralLedgerStore {
  readonly lockBaseCurrency: (
    tenantId: string,
    legalEntityId: string,
  ) => Effect.Effect<string | undefined, DatabaseFailure>
  readonly createAccount: (command: {
    readonly tenantId: string
    readonly code: string
    readonly name: string
    readonly type: AccountType
    readonly parentAccountId: string | null
  }) => Effect.Effect<LedgerAccount, AccountAlreadyExists | InvalidParentAccount | DatabaseFailure>
  readonly listChart: (
    tenantId: string,
  ) => Effect.Effect<ReadonlyArray<LedgerAccount>, DatabaseFailure>
  /** Creates missing template accounts by code and returns every template account. */
  readonly ensureTemplateAccounts: (
    tenantId: string,
    accounts: ReadonlyArray<TemplateAccount>,
  ) => Effect.Effect<ReadonlyArray<LedgerAccount>, DatabaseFailure>
  readonly setPostingRule: (
    rule: PostingRule,
    options: { readonly replace: boolean },
  ) => Effect.Effect<
    PostingRule,
    AccountNotFound | PostingRuleProductNotFound | AccountingLegalEntityNotFound | DatabaseFailure
  >
  readonly listPostingRules: (
    tenantId: string,
    legalEntityId: string,
  ) => Effect.Effect<ReadonlyArray<PostingRule>, DatabaseFailure>
  readonly postEntry: (
    command: PostEntryCommand,
  ) => Effect.Effect<PostEntryOutcome, DatabaseFailure>
  /** The posted opening journal of a legal entity dated on or before `asOf`, if any. */
  readonly openingEntryId: (query: {
    readonly tenantId: string
    readonly legalEntityId: string
    readonly asOf: string
  }) => Effect.Effect<string | undefined, DatabaseFailure>
  readonly accountActivity: (query: {
    readonly tenantId: string
    readonly legalEntityId: string
    readonly from: string | null
    readonly to: string
    readonly accountId?: string
  }) => Effect.Effect<ReadonlyArray<AccountActivity>, DatabaseFailure>
  /** What posted entries of one legal entity moved together, per account; unknown entries add nothing. */
  readonly entryActivity: (query: {
    readonly tenantId: string
    readonly legalEntityId: string
    readonly entryIds: ReadonlyArray<string>
  }) => Effect.Effect<ReadonlyArray<AccountActivity>, DatabaseFailure>
  readonly ledgerLines: (query: {
    readonly tenantId: string
    readonly legalEntityId: string
    readonly accountId: string
    readonly from: string
    readonly to: string
  }) => Effect.Effect<ReadonlyArray<LedgerLineRow>, DatabaseFailure>
}
