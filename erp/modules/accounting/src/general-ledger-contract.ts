import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  InstantString,
  Uuid,
  TrimmedText,
  UpperCode,
  SignedAmount,
  DottedName,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type * as AccountingErrors from "./errors.ts"

const TrimmedNonEmptyString = TrimmedText(256)
const AccountCode = UpperCode(64)

/** Signed exact amount: positive is a debit balance, negative a credit balance. */
const SourceType = DottedName

export const AccountType = Schema.Literals(["asset", "liability", "equity", "revenue", "expense"])

export type AccountType = Schema.Schema.Type<typeof AccountType>

/** Roles a document owner posts to; posting rules resolve each to an account per legal entity. */
export const PostingRole = Schema.Literals([
  "receivable",
  "revenue",
  "output_tax",
  "input_tax",
  "payable",
  "inventory",
  "cost_of_goods_sold",
  "goods_received_not_invoiced",
  "purchase_price_variance",
  "inventory_adjustment",
  "cash",
  "migration_clearing",
  "cash_over_short",
  "customer_advance",
  "supplier_advance",
  "operating_expense",
  "supplier_claim",
  "goods_not_received",
])

export type PostingRole = Schema.Schema.Type<typeof PostingRole>

/** The source type of the one opening journal per legal entity (ADR-0117). */
export const OPENING_BALANCE_SOURCE = "accounting.opening_balance"

/** A chart template id such as `neutral_trading`; localizations add their own. */
export const ChartTemplateId = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,63}$/))

export const LedgerAccount = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  code: AccountCode,
  name: TrimmedNonEmptyString,
  type: AccountType,
  parentAccountId: Schema.NullOr(Uuid),
})

export type LedgerAccount = Schema.Schema.Type<typeof LedgerAccount>

export const PostingRule = Schema.Struct({
  tenantId: Uuid,
  legalEntityId: Uuid,
  role: PostingRole,
  accountId: Uuid,
  /** Present when the rule is only for what is bought of this product. */
  productId: Schema.optionalKey(Uuid),
})

export type PostingRule = Schema.Schema.Type<typeof PostingRule>

const LineAmounts = { debit: FinancialMajorAmount, credit: FinancialMajorAmount }

/** A line names its account directly or through a posting role. */
export const LedgerLineInput = Schema.Union([
  Schema.Struct({
    role: PostingRole,
    /** A rule for this product wins over the one of the role. */
    productId: Schema.optionalKey(Uuid),
    ...LineAmounts,
  }),
  Schema.Struct({ accountId: Uuid, ...LineAmounts }),
])

export type LedgerLineInput = Schema.Schema.Type<typeof LedgerLineInput>

export const LedgerEntryLine = Schema.Struct({ accountId: Uuid, ...LineAmounts })

export type LedgerEntryLine = Schema.Schema.Type<typeof LedgerEntryLine>

export const LedgerEntry = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  legalEntityId: Uuid,
  number: TrimmedNonEmptyString,
  reference: TrimmedNonEmptyString,
  postingDate: CalendarDate,
  description: Schema.NullOr(Schema.String),
  sourceType: Schema.NullOr(SourceType),
  sourceId: Schema.NullOr(Uuid),
  postedAt: InstantString,
  lines: Schema.Array(LedgerEntryLine),
})

export type LedgerEntry = Schema.Schema.Type<typeof LedgerEntry>

export const TrialBalanceRow = Schema.Struct({
  accountId: Uuid,
  code: AccountCode,
  name: TrimmedNonEmptyString,
  type: AccountType,
  parentAccountId: Schema.NullOr(Uuid),
  debit: FinancialMajorAmount,
  credit: FinancialMajorAmount,
  balance: SignedAmount,
})

export const TrialBalance = Schema.Struct({
  legalEntityId: Uuid,
  from: Schema.NullOr(CalendarDate),
  to: CalendarDate,
  rows: Schema.Array(TrialBalanceRow),
  totalDebit: FinancialMajorAmount,
  totalCredit: FinancialMajorAmount,
})

export type TrialBalance = Schema.Schema.Type<typeof TrialBalance>

export const GeneralLedgerLine = Schema.Struct({
  entryId: Uuid,
  number: TrimmedNonEmptyString,
  postingDate: CalendarDate,
  reference: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  debit: FinancialMajorAmount,
  credit: FinancialMajorAmount,
  balance: SignedAmount,
})

export const GeneralLedger = Schema.Struct({
  legalEntityId: Uuid,
  account: LedgerAccount,
  from: CalendarDate,
  to: CalendarDate,
  openingBalance: SignedAmount,
  lines: Schema.Array(GeneralLedgerLine),
  closingBalance: SignedAmount,
})

export type GeneralLedger = Schema.Schema.Type<typeof GeneralLedger>

/** One account's own activity in its natural sign: debit minus credit for assets and expenses, credit minus debit otherwise. Roll up by `parentAccountId`. */
export const StatementRow = Schema.Struct({
  accountId: Uuid,
  code: AccountCode,
  name: TrimmedNonEmptyString,
  parentAccountId: Schema.NullOr(Uuid),
  amount: SignedAmount,
})

export const StatementSection = Schema.Struct({
  rows: Schema.Array(StatementRow),
  total: SignedAmount,
})

export const ProfitAndLoss = Schema.Struct({
  legalEntityId: Uuid,
  from: CalendarDate,
  to: CalendarDate,
  revenue: StatementSection,
  expenses: StatementSection,
  netIncome: SignedAmount,
})

export type ProfitAndLoss = Schema.Schema.Type<typeof ProfitAndLoss>

/**
 * Balances at the end of `asOf`. Nothing closes a fiscal year yet, so `unclosedEarnings` is every
 * revenue minus every expense posted up to `asOf`, and it balances the sheet.
 */
export const BalanceSheet = Schema.Struct({
  legalEntityId: Uuid,
  asOf: CalendarDate,
  assets: StatementSection,
  liabilities: StatementSection,
  equity: StatementSection,
  unclosedEarnings: SignedAmount,
  totalLiabilitiesAndEquity: SignedAmount,
})

export type BalanceSheet = Schema.Schema.Type<typeof BalanceSheet>

export const MigrationClearingVerification = Schema.Struct({
  legalEntityId: Uuid,
  accountId: Uuid,
  asOf: CalendarDate,
  openingEntryId: Uuid,
})

export type MigrationClearingVerification = Schema.Schema.Type<typeof MigrationClearingVerification>

export const RoleBalance = Schema.Struct({
  legalEntityId: Uuid,
  role: PostingRole,
  accountId: Uuid,
  asOf: CalendarDate,
  balance: SignedAmount,
})

export type RoleBalance = Schema.Schema.Type<typeof RoleBalance>

const ScopedInput = { principal: Principal, tenantId: Uuid }

export const CreateLedgerAccountInput = Schema.Struct({
  ...ScopedInput,
  code: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  type: AccountType,
  parentAccountId: Schema.optionalKey(Uuid),
})

export const ListChartInput = Schema.Struct({ ...ScopedInput })

export const ApplyChartTemplateInput = Schema.Struct({
  ...ScopedInput,
  template: ChartTemplateId,
  /** When given, also configures the template's posting rules for this legal entity. */
  legalEntityId: Schema.optionalKey(Uuid),
})

export const ConfigurePostingRuleInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  role: PostingRole,
  accountId: Uuid,
  /** A rule for one product: what is bought of it goes to another expense account. */
  productId: Schema.optionalKey(Uuid),
}).check(
  Schema.makeFilter(
    ({ role, productId }) => productId === undefined || role === "operating_expense",
    { expected: "a product only with the operating_expense role" },
  ),
)

export const ListPostingRulesInput = Schema.Struct({ ...ScopedInput, legalEntityId: Uuid })

const EntryFields = {
  ...ScopedInput,
  legalEntityId: Uuid,
  postingDate: CalendarDate,
  /** Idempotency key: posting the same reference again returns the posted entry. */
  reference: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  lines: Schema.Array(LedgerLineInput).check(Schema.isMinLength(2)),
}

export const PostManualEntryInput = Schema.Struct(EntryFields)

export const PostDocumentEntryInput = Schema.Struct({
  ...EntryFields,
  source: Schema.Struct({ type: SourceType, id: Uuid }),
})

/** The opposite of entries that one document posted before, as one entry. */
export const PostDocumentReversalInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  postingDate: CalendarDate,
  reference: EntryFields.reference,
  description: EntryFields.description,
  source: PostDocumentEntryInput.fields.source,
  entryIds: Schema.Array(Uuid).check(Schema.isMinLength(1)),
})

export const CheckDocumentCurrencyInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Uuid,
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
})

export type PostDocumentEntryCommand = Schema.Schema.Type<typeof PostDocumentEntryInput>

/**
 * The one opening journal of a legal entity: every GL balance except the AR, AP, and stock control
 * accounts, which their owners load against `migration_clearing` (ADR-0117). It is keyed by the
 * legal entity, so repeating the same command returns the posted entry.
 */
export const PostOpeningJournalInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  postingDate: CalendarDate,
  description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  lines: Schema.Array(LedgerLineInput).check(Schema.isMinLength(2)),
})

export const VerifyMigrationClearingInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  asOf: CalendarDate,
})

export const ProfitAndLossInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  from: CalendarDate,
  to: CalendarDate,
})

export const BalanceSheetInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  asOf: CalendarDate,
})

export const TrialBalanceInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  from: Schema.optionalKey(CalendarDate),
  to: CalendarDate,
})

export const GeneralLedgerInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  accountId: Uuid,
  from: CalendarDate,
  to: CalendarDate,
})

export const RoleBalanceInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  role: PostingRole,
  asOf: CalendarDate,
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export type PostEntryFailure =
  | AccountingErrors.AccountingLegalEntityNotFound
  | AccountingErrors.AccountingPeriodNotOpen
  | AccountingErrors.AccountNotFound
  | AccountingErrors.FinancialEngineActivated
  | AccountingErrors.InvalidJournalLine
  | AccountingErrors.JournalIdempotencyConflict
  | AccountingErrors.MigrationSignedOff
  | AccountingErrors.PostingRuleNotFound
  | AccountingErrors.UnbalancedJournal
  | CommonFailure

export type PostOpeningJournalFailure =
  | AccountingErrors.OpeningJournalControlAccount
  | PostEntryFailure

/**
 * Days that another module closed for an account, such as the cash drawer (ADR-0193). Documents ask
 * their own module; a manual entry has no owner to ask, so Accounting runs its posting through this.
 */
export interface AccountDays {
  /** Keeps the days as they are while `post` runs, and undoes it when it touched a closed one. */
  readonly whileOpen: <E, R>(
    legalEntity: { readonly tenantId: string; readonly legalEntityId: string },
    post: Effect.Effect<LedgerEntry, E, R>,
  ) => Effect.Effect<LedgerEntry, E | AccountingErrors.AccountDayClosed | DatabaseFailure, R>
}

export const AccountDays = Context.Service<AccountDays>("tumaata/AccountDays")

/**
 * The general ledger: chart of accounts, posting rules, numbered legal-entity journals, and the
 * trial balance and general-ledger reports (ADR-0096). Document owners post through
 * `postDocumentEntry` inside their own transaction.
 */
export interface GeneralLedgerService {
  readonly createAccount: (
    input: Schema.Codec.Encoded<typeof CreateLedgerAccountInput>,
  ) => Effect.Effect<
    LedgerAccount,
    AccountingErrors.AccountAlreadyExists | AccountingErrors.InvalidParentAccount | CommonFailure
  >
  readonly listChart: (
    input: Schema.Codec.Encoded<typeof ListChartInput>,
  ) => Effect.Effect<ReadonlyArray<LedgerAccount>, CommonFailure>
  readonly applyChartTemplate: (
    input: Schema.Codec.Encoded<typeof ApplyChartTemplateInput>,
  ) => Effect.Effect<
    ReadonlyArray<LedgerAccount>,
    | AccountingErrors.AccountingLegalEntityNotFound
    | AccountingErrors.ChartTemplateNotFound
    | CommonFailure
  >
  readonly configurePostingRule: (
    input: Schema.Codec.Encoded<typeof ConfigurePostingRuleInput>,
  ) => Effect.Effect<
    PostingRule,
    | AccountingErrors.AccountNotFound
    | AccountingErrors.PostingRuleProductNotFound
    | AccountingErrors.AccountingLegalEntityNotFound
    | CommonFailure
  >
  readonly listPostingRules: (
    input: Schema.Codec.Encoded<typeof ListPostingRulesInput>,
  ) => Effect.Effect<ReadonlyArray<PostingRule>, CommonFailure>
  readonly postManualEntry: (
    input: Schema.Codec.Encoded<typeof PostManualEntryInput>,
  ) => Effect.Effect<LedgerEntry, AccountingErrors.AccountDayClosed | PostEntryFailure>
  readonly postDocumentEntry: (
    input: Schema.Codec.Encoded<typeof PostDocumentEntryInput>,
  ) => Effect.Effect<LedgerEntry, PostEntryFailure>
  /** Posts the opposite of a document's own entries, on the accounts they used then. */
  readonly postDocumentReversal: (
    input: Schema.Codec.Encoded<typeof PostDocumentReversalInput>,
  ) => Effect.Effect<LedgerEntry, PostEntryFailure>
  readonly checkDocumentCurrency: (
    input: Schema.Codec.Encoded<typeof CheckDocumentCurrencyInput>,
  ) => Effect.Effect<
    void,
    | AccountingErrors.AccountingLegalEntityNotFound
    | AccountingErrors.DocumentCurrencyMismatch
    | CommonFailure
  >
  readonly postOpeningJournal: (
    input: Schema.Codec.Encoded<typeof PostOpeningJournalInput>,
  ) => Effect.Effect<LedgerEntry, PostOpeningJournalFailure>
  /**
   * Succeeds only when the legal entity has an opening journal and `migration_clearing` is exactly
   * zero at `asOf`; otherwise sign-off is blocked.
   */
  readonly verifyMigrationClearing: (
    input: Schema.Codec.Encoded<typeof VerifyMigrationClearingInput>,
  ) => Effect.Effect<
    MigrationClearingVerification,
    | AccountingErrors.MigrationClearingNotZero
    | AccountingErrors.OpeningJournalNotPosted
    | AccountingErrors.PostingRuleNotFound
    | CommonFailure
  >
  readonly profitAndLoss: (
    input: Schema.Codec.Encoded<typeof ProfitAndLossInput>,
  ) => Effect.Effect<ProfitAndLoss, CommonFailure>
  readonly balanceSheet: (
    input: Schema.Codec.Encoded<typeof BalanceSheetInput>,
  ) => Effect.Effect<BalanceSheet, CommonFailure>
  readonly trialBalance: (
    input: Schema.Codec.Encoded<typeof TrialBalanceInput>,
  ) => Effect.Effect<TrialBalance, CommonFailure>
  readonly generalLedger: (
    input: Schema.Codec.Encoded<typeof GeneralLedgerInput>,
  ) => Effect.Effect<GeneralLedger, AccountingErrors.AccountNotFound | CommonFailure>
  readonly roleBalance: (
    input: Schema.Codec.Encoded<typeof RoleBalanceInput>,
  ) => Effect.Effect<RoleBalance, AccountingErrors.PostingRuleNotFound | CommonFailure>
  /**
   * The signed debit balance of one account at the end of a day. For a module that already
   * authorized its caller and needs one account, not the right to read the ledger.
   */
  readonly accountBalance: (account: {
    readonly tenantId: string
    readonly legalEntityId: string
    readonly accountId: string
    readonly asOf: string
  }) => Effect.Effect<string, DatabaseFailure>
  /** The base currency of a legal entity, for a module that already authorized its caller. */
  readonly baseCurrency: (legalEntity: {
    readonly tenantId: string
    readonly legalEntityId: string
  }) => Effect.Effect<string, AccountingErrors.AccountingLegalEntityNotFound | DatabaseFailure>
}

export const GeneralLedgerService = Context.Service<GeneralLedgerService>(
  "tumaata/GeneralLedgerService",
)
