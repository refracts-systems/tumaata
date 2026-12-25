import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import {
  addDays,
  formatSignedMinor,
  omitUndefined,
  requireExactMajorToMinor,
  requireSignedMajorToMinor,
  typedEntries,
} from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { AccountingCapabilities } from "./capabilities.ts"
import { journalBalances } from "./journal-balance.ts"
import { ChartTemplateRegistry, templateById } from "./chart-templates.ts"
import { buildBalanceSheet, buildProfitAndLoss } from "./financial-statements.ts"
import { OPENING_CONTROL_ROLES, openingJournalReference } from "./opening-journal.ts"
import {
  PostDocumentReversalInput,
  AccountDays,
  ApplyChartTemplateInput,
  BalanceSheetInput,
  CheckDocumentCurrencyInput,
  ConfigurePostingRuleInput,
  CreateLedgerAccountInput,
  GeneralLedgerInput,
  type GeneralLedgerService,
  type LedgerLineInput,
  ListChartInput,
  ListPostingRulesInput,
  OPENING_BALANCE_SOURCE,
  PostDocumentEntryInput,
  PostManualEntryInput,
  PostOpeningJournalInput,
  ProfitAndLossInput,
  RoleBalanceInput,
  TrialBalanceInput,
  VerifyMigrationClearingInput,
} from "./general-ledger-contract.ts"
import {
  type GeneralLedgerStore,
  type PostEntryCommand,
  PostEntryOutcome,
} from "./general-ledger-store.ts"
import {
  AccountingLegalEntityNotFound,
  AccountingPeriodNotOpen,
  AccountNotFound,
  ChartTemplateNotFound,
  DocumentCurrencyMismatch,
  FinancialEngineActivated,
  InvalidJournalLine,
  JournalIdempotencyConflict,
  MigrationClearingNotZero,
  MigrationSignedOff,
  OpeningJournalControlAccount,
  OpeningJournalNotPosted,
  PostingRuleNotFound,
  UnbalancedJournal,
} from "./errors.ts"

const minor = (value: string) => requireExactMajorToMinor(value, 2)
const signed = (value: bigint) => formatSignedMinor(value, 2)

/** Every line carries exactly one positive side, and debits equal credits. */
const validateLines = (lines: ReadonlyArray<LedgerLineInput>) => {
  let debit = 0n
  let credit = 0n

  for (const [index, line] of lines.entries()) {
    const lineDebit = minor(line.debit)
    const lineCredit = minor(line.credit)

    if (lineDebit > 0n === lineCredit > 0n) return new InvalidJournalLine({ index })
    debit += lineDebit
    credit += lineCredit
  }

  return journalBalances(lines.length, debit, credit)
    ? undefined
    : new UnbalancedJournal({ debit: signed(debit), credit: signed(credit) })
}

export const makeGeneralLedgerServiceFromStore = <R>(
  storeEffect: Effect.Effect<GeneralLedgerStore, never, R>,
) =>
  Effect.gen(function* () {
    const store = yield* storeEffect
    const authorization = yield* AuthorizationService
    const accountDays = yield* AccountDays

    // Localizations contribute charts through the registry; none are contributed by default.
    const contributed = Option.getOrElse(
      yield* Effect.serviceOption(ChartTemplateRegistry),
      () => ({
        templates: {},
      }),
    )

    const authorized = scopedCommand(authorization)
    // Each report, posting, and rule is about one legal entity, so a grant for it is enough (ADR-0187).
    const ofEntity = legalEntityCommand(authorization)

    const record = Effect.fn("GeneralLedgerService.post")(function* (command: PostEntryCommand) {
      const invalid = validateLines(command.lines)

      if (invalid !== undefined) return yield* Effect.fail(invalid)
      const outcome = yield* store.postEntry(command)
      const scope = { tenantId: command.tenantId, legalEntityId: command.legalEntityId }

      return yield* PostEntryOutcome.$match(outcome, {
        Posted: ({ entry }) => Effect.succeed(entry),
        ControlAccountLine: ({ role, accountId }) =>
          Effect.fail(new OpeningJournalControlAccount({ ...scope, role, accountId })),
        NotConfigured: () => Effect.fail(new AccountingLegalEntityNotFound(scope)),
        EngineActivated: () => Effect.fail(new FinancialEngineActivated(scope)),
        MigrationSignedOff: () => Effect.fail(new MigrationSignedOff(scope)),
        PeriodNotOpen: () => Effect.fail(new AccountingPeriodNotOpen(scope)),
        RuleMissing: ({ role }) => Effect.fail(new PostingRuleNotFound({ ...scope, role })),
        AccountMissing: () => Effect.fail(new AccountNotFound({ tenantId: command.tenantId })),
        IdempotencyConflict: () =>
          Effect.fail(
            new JournalIdempotencyConflict({
              tenantId: command.tenantId,
              reference: command.reference,
            }),
          ),
      })
    })

    /** Only the opening journal names control roles, so no other posting can be refused for one. */
    const post = (command: PostEntryCommand) =>
      record(command).pipe(Effect.catchTag("OpeningJournalControlAccount", Effect.die))

    const createAccount = Effect.fn("GeneralLedgerService.createAccount")(function* (
      input: Schema.Codec.Encoded<typeof CreateLedgerAccountInput>,
    ) {
      const decoded = yield* authorized(
        CreateLedgerAccountInput,
        AccountingCapabilities.accountCreate,
      )(input)

      return yield* store.createAccount({
        tenantId: decoded.tenantId,
        code: decoded.code.toUpperCase(),
        name: decoded.name,
        type: decoded.type,
        parentAccountId: decoded.parentAccountId ?? null,
      })
    })

    const listChart = Effect.fn("GeneralLedgerService.listChart")(function* (
      input: Schema.Codec.Encoded<typeof ListChartInput>,
    ) {
      const decoded = yield* authorized(ListChartInput, AccountingCapabilities.accountRead)(input)

      return yield* store.listChart(decoded.tenantId)
    })

    const applyChartTemplate = Effect.fn("GeneralLedgerService.applyChartTemplate")(function* (
      input: Schema.Codec.Encoded<typeof ApplyChartTemplateInput>,
    ) {
      const decoded = yield* authorized(
        ApplyChartTemplateInput,
        AccountingCapabilities.chartApply,
      )(input)

      const template = templateById(contributed.templates, decoded.template)

      if (template === undefined) {
        return yield* Effect.fail(
          new ChartTemplateNotFound({ tenantId: decoded.tenantId, template: decoded.template }),
        )
      }

      const created = yield* store.ensureTemplateAccounts(decoded.tenantId, template.accounts)

      if (decoded.legalEntityId !== undefined) {
        yield* authorization.authorize({
          principal: decoded.principal,
          tenantId: decoded.tenantId,
          legalEntityId: decoded.legalEntityId,
          capability: AccountingCapabilities.postingRuleConfigure,
        })

        const byCode = new Map(created.map((account) => [account.code, account.id]))

        for (const [role, code] of typedEntries(template.postingRules)) {
          // Existing rules win: applying a template never remaps a configured role.
          yield* store
            .setPostingRule(
              {
                tenantId: decoded.tenantId,
                legalEntityId: decoded.legalEntityId,
                role,
                accountId: byCode.get(code)!,
              },
              { replace: false },
            )
            .pipe(
              Effect.catchTag("AccountNotFound", () =>
                Effect.die(new Error(`template account ${code} was not created`)),
              ),
              // A template has no rule for a product.
              Effect.catchTag("PostingRuleProductNotFound", (error) => Effect.die(error)),
            )
        }
      }

      return created
    })

    const configurePostingRule = Effect.fn("GeneralLedgerService.configurePostingRule")(function* (
      input: Schema.Codec.Encoded<typeof ConfigurePostingRuleInput>,
    ) {
      const decoded = yield* ofEntity(
        ConfigurePostingRuleInput,
        AccountingCapabilities.postingRuleConfigure,
      )(input)

      return yield* store.setPostingRule(
        {
          tenantId: decoded.tenantId,
          legalEntityId: decoded.legalEntityId,
          role: decoded.role,
          accountId: decoded.accountId,
          ...omitUndefined({ productId: decoded.productId }),
        },
        { replace: true },
      )
    })

    const listPostingRules = Effect.fn("GeneralLedgerService.listPostingRules")(function* (
      input: Schema.Codec.Encoded<typeof ListPostingRulesInput>,
    ) {
      const decoded = yield* ofEntity(
        ListPostingRulesInput,
        AccountingCapabilities.postingRuleRead,
      )(input)

      return yield* store.listPostingRules(decoded.tenantId, decoded.legalEntityId)
    })

    const postManualEntry = Effect.fn("GeneralLedgerService.postManualEntry")(function* (
      input: Schema.Codec.Encoded<typeof PostManualEntryInput>,
    ) {
      const decoded = yield* ofEntity(
        PostManualEntryInput,
        AccountingCapabilities.journalPost,
      )(input)

      const entry = post({
        tenantId: decoded.tenantId,
        legalEntityId: decoded.legalEntityId,
        postingDate: decoded.postingDate,
        reference: decoded.reference,
        description: decoded.description ?? null,
        source: null,
        lines: decoded.lines,
      })

      return yield* accountDays.whileOpen(decoded, entry)
    })

    const postDocumentEntry = Effect.fn("GeneralLedgerService.postDocumentEntry")(function* (
      input: Schema.Codec.Encoded<typeof PostDocumentEntryInput>,
    ) {
      const decoded = yield* ofEntity(
        PostDocumentEntryInput,
        AccountingCapabilities.documentJournalPost,
      )(input)

      return yield* post({
        tenantId: decoded.tenantId,
        legalEntityId: decoded.legalEntityId,
        postingDate: decoded.postingDate,
        reference: decoded.reference,
        description: decoded.description ?? null,
        source: decoded.source,
        lines: decoded.lines,
      })
    })

    const postDocumentReversal = Effect.fn("GeneralLedgerService.postDocumentReversal")(function* (
      input: Schema.Codec.Encoded<typeof PostDocumentReversalInput>,
    ) {
      const { entryIds, description, ...entry } = yield* ofEntity(
        PostDocumentReversalInput,
        AccountingCapabilities.documentJournalPost,
      )(input)

      const activity = yield* store.entryActivity({ ...entry, entryIds })

      const lines = activity.flatMap(({ accountId, debit, credit }) => {
        const net = minor(debit) - minor(credit)

        if (net === 0n) return []

        return net > 0n
          ? [{ accountId, debit: "0", credit: signed(net) }]
          : [{ accountId, debit: signed(-net), credit: "0" }]
      })

      return yield* post({ ...entry, description: description ?? null, lines })
    })

    const checkDocumentCurrency = Effect.fn("GeneralLedgerService.checkDocumentCurrency")(
      function* (input: Schema.Codec.Encoded<typeof CheckDocumentCurrencyInput>) {
        const { tenantId, legalEntityId, currency } = yield* ofEntity(
          CheckDocumentCurrencyInput,
          AccountingCapabilities.documentJournalPost,
        )(input)

        const baseCurrency = yield* store.lockBaseCurrency(tenantId, legalEntityId)

        if (baseCurrency === undefined) {
          return yield* Effect.fail(new AccountingLegalEntityNotFound({ tenantId, legalEntityId }))
        }

        if (currency !== baseCurrency) {
          return yield* Effect.fail(new DocumentCurrencyMismatch({ currency, baseCurrency }))
        }
      },
    )

    const trialBalance = Effect.fn("GeneralLedgerService.trialBalance")(function* (
      input: Schema.Codec.Encoded<typeof TrialBalanceInput>,
    ) {
      const decoded = yield* ofEntity(TrialBalanceInput, AccountingCapabilities.ledgerRead)(input)

      const activity = yield* store.accountActivity({
        tenantId: decoded.tenantId,
        legalEntityId: decoded.legalEntityId,
        from: decoded.from ?? null,
        to: decoded.to,
      })

      const chart = new Map(
        (yield* store.listChart(decoded.tenantId)).map((account) => [account.id, account]),
      )

      let totalDebit = 0n
      let totalCredit = 0n

      const rows = activity
        .map((row) => {
          const account = chart.get(row.accountId)!
          totalDebit += minor(row.debit)
          totalCredit += minor(row.credit)

          return {
            accountId: account.id,
            code: account.code,
            name: account.name,
            type: account.type,
            parentAccountId: account.parentAccountId,
            debit: row.debit,
            credit: row.credit,
            balance: signed(minor(row.debit) - minor(row.credit)),
          }
        })
        .toSorted((left, right) => left.code.localeCompare(right.code))

      return {
        legalEntityId: decoded.legalEntityId,
        from: decoded.from ?? null,
        to: decoded.to,
        rows,
        totalDebit: signed(totalDebit),
        totalCredit: signed(totalCredit),
      }
    })

    const generalLedger = Effect.fn("GeneralLedgerService.generalLedger")(function* (
      input: Schema.Codec.Encoded<typeof GeneralLedgerInput>,
    ) {
      const decoded = yield* ofEntity(GeneralLedgerInput, AccountingCapabilities.ledgerRead)(input)

      const account = (yield* store.listChart(decoded.tenantId)).find(
        (candidate) => candidate.id === decoded.accountId,
      )

      if (account === undefined) {
        return yield* Effect.fail(new AccountNotFound({ tenantId: decoded.tenantId }))
      }

      const scope = {
        tenantId: decoded.tenantId,
        legalEntityId: decoded.legalEntityId,
        accountId: decoded.accountId,
      }

      const opening = yield* store.accountActivity({
        ...scope,
        from: null,
        to: addDays(decoded.from, -1),
      })

      let balance = opening.reduce((sum, row) => sum + minor(row.debit) - minor(row.credit), 0n)
      const openingBalance = signed(balance)

      const lines = (yield* store.ledgerLines({
        ...scope,
        from: decoded.from,
        to: decoded.to,
      })).map((line) => {
        balance += minor(line.debit) - minor(line.credit)

        return { ...line, balance: signed(balance) }
      })

      return {
        legalEntityId: decoded.legalEntityId,
        account,
        from: decoded.from,
        to: decoded.to,
        openingBalance,
        lines,
        closingBalance: signed(balance),
      }
    })

    const roleBalance = Effect.fn("GeneralLedgerService.roleBalance")(function* (
      input: Schema.Codec.Encoded<typeof RoleBalanceInput>,
    ) {
      const decoded = yield* ofEntity(RoleBalanceInput, AccountingCapabilities.ledgerRead)(input)

      const rule = (yield* store.listPostingRules(decoded.tenantId, decoded.legalEntityId)).find(
        (candidate) => candidate.role === decoded.role && candidate.productId === undefined,
      )

      if (rule === undefined) {
        return yield* Effect.fail(
          new PostingRuleNotFound({
            tenantId: decoded.tenantId,
            legalEntityId: decoded.legalEntityId,
            role: decoded.role,
          }),
        )
      }

      const activity = yield* store.accountActivity({
        tenantId: decoded.tenantId,
        legalEntityId: decoded.legalEntityId,
        accountId: rule.accountId,
        from: null,
        to: decoded.asOf,
      })

      const balance = activity.reduce((sum, row) => sum + minor(row.debit) - minor(row.credit), 0n)

      return {
        legalEntityId: decoded.legalEntityId,
        role: decoded.role,
        accountId: rule.accountId,
        asOf: decoded.asOf,
        balance: signed(balance),
      }
    })

    const accountBalance = Effect.fn("GeneralLedgerService.accountBalance")(function* ({
      asOf,
      ...account
    }: Parameters<GeneralLedgerService["accountBalance"]>[0]) {
      const activity = yield* store.accountActivity({ ...account, from: null, to: asOf })

      return signed(activity.reduce((sum, row) => sum + minor(row.debit) - minor(row.credit), 0n))
    })

    const baseCurrency = Effect.fn("GeneralLedgerService.baseCurrency")(function* ({
      tenantId,
      legalEntityId,
    }: Parameters<GeneralLedgerService["baseCurrency"]>[0]) {
      const currency = yield* store.lockBaseCurrency(tenantId, legalEntityId)

      return (
        currency ??
        (yield* Effect.fail(new AccountingLegalEntityNotFound({ tenantId, legalEntityId })))
      )
    })

    const postOpeningJournal = Effect.fn("GeneralLedgerService.postOpeningJournal")(function* (
      input: Schema.Codec.Encoded<typeof PostOpeningJournalInput>,
    ) {
      const decoded = yield* ofEntity(
        PostOpeningJournalInput,
        AccountingCapabilities.openingBalancePost,
      )(input)

      return yield* record({
        tenantId: decoded.tenantId,
        legalEntityId: decoded.legalEntityId,
        postingDate: decoded.postingDate,
        // One opening journal per legal entity, so the legal entity is the idempotency key.
        reference: openingJournalReference(decoded.legalEntityId),
        description: decoded.description ?? null,
        source: { type: OPENING_BALANCE_SOURCE, id: decoded.legalEntityId },
        lines: decoded.lines,
        controlRoles: OPENING_CONTROL_ROLES,
      })
    })

    const verifyMigrationClearing = Effect.fn("GeneralLedgerService.verifyMigrationClearing")(
      function* (input: Schema.Codec.Encoded<typeof VerifyMigrationClearingInput>) {
        const decoded = yield* ofEntity(
          VerifyMigrationClearingInput,
          AccountingCapabilities.ledgerRead,
        )(input)

        const clearing = yield* roleBalance({ ...decoded, role: "migration_clearing" })
        const scope = { tenantId: decoded.tenantId, legalEntityId: decoded.legalEntityId }

        const openingEntryId = yield* store.openingEntryId({
          ...scope,
          asOf: decoded.asOf,
        })

        // A zero balance with no opening journal means nothing was loaded, not that it reconciles.
        if (openingEntryId === undefined) {
          return yield* Effect.fail(new OpeningJournalNotPosted(scope))
        }

        if (requireSignedMajorToMinor(clearing.balance, 2) !== 0n) {
          return yield* Effect.fail(
            new MigrationClearingNotZero({
              ...scope,
              asOf: decoded.asOf,
              balance: clearing.balance,
            }),
          )
        }

        return {
          legalEntityId: decoded.legalEntityId,
          accountId: clearing.accountId,
          asOf: decoded.asOf,
          openingEntryId,
        }
      },
    )

    const chartById = (tenantId: string) =>
      store
        .listChart(tenantId)
        .pipe(Effect.map((chart) => new Map(chart.map((account) => [account.id, account]))))

    const profitAndLoss = Effect.fn("GeneralLedgerService.profitAndLoss")(function* (
      input: Schema.Codec.Encoded<typeof ProfitAndLossInput>,
    ) {
      const decoded = yield* ofEntity(ProfitAndLossInput, AccountingCapabilities.ledgerRead)(input)

      const activity = yield* store.accountActivity({
        tenantId: decoded.tenantId,
        legalEntityId: decoded.legalEntityId,
        from: decoded.from,
        to: decoded.to,
      })

      return buildProfitAndLoss(
        { legalEntityId: decoded.legalEntityId, from: decoded.from, to: decoded.to },
        activity,
        yield* chartById(decoded.tenantId),
      )
    })

    const balanceSheet = Effect.fn("GeneralLedgerService.balanceSheet")(function* (
      input: Schema.Codec.Encoded<typeof BalanceSheetInput>,
    ) {
      const decoded = yield* ofEntity(BalanceSheetInput, AccountingCapabilities.ledgerRead)(input)

      const activity = yield* store.accountActivity({
        tenantId: decoded.tenantId,
        legalEntityId: decoded.legalEntityId,
        from: null,
        to: decoded.asOf,
      })

      return buildBalanceSheet(
        { legalEntityId: decoded.legalEntityId, asOf: decoded.asOf },
        activity,
        yield* chartById(decoded.tenantId),
      )
    })

    return {
      createAccount,
      listChart,
      applyChartTemplate,
      configurePostingRule,
      listPostingRules,
      postManualEntry,
      postDocumentEntry,
      postDocumentReversal,
      checkDocumentCurrency,
      postOpeningJournal,
      verifyMigrationClearing,
      profitAndLoss,
      balanceSheet,
      trialBalance,
      generalLedger,
      roleBalance,
      accountBalance,
      baseCurrency,
    } satisfies GeneralLedgerService
  })
