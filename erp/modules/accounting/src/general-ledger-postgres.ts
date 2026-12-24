import { and, asc, eq, gte, inArray, lte, sql, sum } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"

import {
  accountingPeriods,
  accounts,
  journalEntries,
  journalLines,
  legalEntityAccountingConfigurations,
  postingRules,
} from "../../../../db/schema/accounting.ts"
import {
  Database,
  isDatabaseConstraint,
  omitUndefined,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { NumberingService } from "../../../../framework/modules/numbering/mod.ts"
import {
  type LedgerAccount,
  type LedgerEntry,
  OPENING_BALANCE_SOURCE,
  type PostingRole,
  type PostingRule,
} from "./general-ledger-contract.ts"
import { firstControlAccountLine } from "./opening-journal.ts"
import { type Posting, postingKey } from "./posting-key.ts"
import {
  type GeneralLedgerStore,
  type PostEntryCommand,
  PostEntryOutcome,
} from "./general-ledger-store.ts"
import {
  AccountAlreadyExists,
  AccountingLegalEntityNotFound,
  AccountNotFound,
  InvalidParentAccount,
  PostingRuleProductNotFound,
} from "./errors.ts"

const ruleSelection = {
  tenantId: postingRules.tenantId,
  legalEntityId: postingRules.legalEntityId,
  role: postingRules.role,
  accountId: postingRules.accountId,
  productId: postingRules.productId,
}

const toRule = ({
  productId,
  ...rule
}: Omit<PostingRule, "productId"> & { readonly productId: string | null }): PostingRule => ({
  ...rule,
  ...omitUndefined({ productId: productId ?? undefined }),
})

/** The account of each role, and of what is bought of a product with a rule of its own. */
type PostingRules = {
  readonly rules: ReadonlyMap<PostingRole, string>
  readonly ofProduct: ReadonlyMap<string, string>
}

const accountSelection = {
  id: accounts.id,
  tenantId: accounts.tenantId,
  code: accounts.code,
  name: accounts.name,
  type: accounts.type,
  parentAccountId: accounts.parentAccountId,
}

/** Normalizes a NUMERIC string to two decimals without floating point. */
const normalize = (value: string) => {
  const negative = value.startsWith("-")
  const [whole = "0", fraction = ""] = (negative ? value.slice(1) : value).split(".")

  return `${negative ? "-" : ""}${whole}.${fraction.padEnd(2, "0").slice(0, 2)}`
}

const NO_SOURCE = { type: null, id: null } as const

const commandPosting = (command: PostEntryCommand): Posting => {
  const source = command.source ?? NO_SOURCE

  return {
    legalEntityId: command.legalEntityId,
    postingDate: command.postingDate,
    sourceType: source.type,
    sourceId: source.id,
  }
}

const POSTED_STATUSES = ["posted", "reversed"] as const

type AccountLine = { accountId: string; debit: string; credit: string }

export const makeGeneralLedgerPostgresStore = Effect.fn("GeneralLedger.makePostgresStore")(
  function* () {
    const database = yield* Database
    const numbering = yield* NumberingService

    const createAccount: GeneralLedgerStore["createAccount"] = (command) =>
      database
        .query(
          (db) =>
            db
              .insert(accounts)
              .values({
                tenantId: command.tenantId,
                code: command.code,
                name: command.name,
                type: command.type,
                parentAccountId: command.parentAccountId,
              })
              .returning(accountSelection),
          "accounting.ledger.account.create",
        )
        .pipe(
          Effect.map((rows) => rows[0]!),
          Effect.mapError((error) => {
            if (isDatabaseConstraint(error, "accounts_tenant_code_key")) {
              return new AccountAlreadyExists({ tenantId: command.tenantId, code: command.code })
            }

            if (
              command.parentAccountId !== null &&
              isDatabaseConstraint(error, "accounts_parent_same_type_fkey", "23503")
            ) {
              return new InvalidParentAccount({
                tenantId: command.tenantId,
                parentAccountId: command.parentAccountId,
              })
            }

            return error
          }),
        )

    const listChart: GeneralLedgerStore["listChart"] = (tenantId) =>
      database.query(
        (db) =>
          db
            .select(accountSelection)
            .from(accounts)
            .where(eq(accounts.tenantId, tenantId))
            .orderBy(asc(accounts.code)),
        "accounting.ledger.chart.list",
      )

    const ensureTemplateAccounts: GeneralLedgerStore["ensureTemplateAccounts"] = (
      tenantId,
      template,
    ) =>
      database.transaction(async (tx) => {
        const byCode = new Map<string, LedgerAccount>()

        const existing = await tx
          .select(accountSelection)
          .from(accounts)
          .where(
            and(
              eq(accounts.tenantId, tenantId),
              inArray(
                accounts.code,
                template.map((account) => account.code),
              ),
            ),
          )

        for (const account of existing) byCode.set(account.code, account)

        // Template order lists parents before children.
        for (const account of template) {
          if (byCode.has(account.code)) continue

          const parent =
            account.parentCode === undefined ? undefined : byCode.get(account.parentCode)

          const created = (
            await tx
              .insert(accounts)
              .values({
                tenantId,
                code: account.code,
                name: account.name,
                type: account.type,
                parentAccountId: parent?.type === account.type ? parent.id : null,
              })
              .returning(accountSelection)
          )[0]!

          byCode.set(created.code, created)
        }

        return template.map((account) => byCode.get(account.code)!)
      }, "accounting.ledger.chart.template")

    const setPostingRule: GeneralLedgerStore["setPostingRule"] = (rule, options) =>
      database
        .query((db) => {
          const insert = db.insert(postingRules).values(rule)

          return (
            options.replace
              ? insert.onConflictDoUpdate({
                  target: [
                    postingRules.tenantId,
                    postingRules.legalEntityId,
                    postingRules.role,
                    postingRules.productId,
                  ],
                  set: { accountId: rule.accountId, updatedAt: new Date() },
                })
              : insert.onConflictDoNothing()
          ).returning(ruleSelection)
        }, "accounting.ledger.posting_rule.set")
        .pipe(
          Effect.map((rows) => (rows[0] === undefined ? rule : toRule(rows[0]))),
          Effect.mapError((error) => {
            if (isDatabaseConstraint(error, "posting_rules_account_fkey", "23503")) {
              return new AccountNotFound({ tenantId: rule.tenantId })
            }

            if (
              rule.productId !== undefined &&
              isDatabaseConstraint(error, "posting_rules_product_fkey", "23503")
            ) {
              return new PostingRuleProductNotFound({
                tenantId: rule.tenantId,
                productId: rule.productId,
              })
            }

            if (isDatabaseConstraint(error, "posting_rules_legal_entity_fkey", "23503")) {
              return new AccountingLegalEntityNotFound({
                tenantId: rule.tenantId,
                legalEntityId: rule.legalEntityId,
              })
            }

            return error
          }),
        )

    const listPostingRules: GeneralLedgerStore["listPostingRules"] = (tenantId, legalEntityId) =>
      database
        .query(
          (db) =>
            db
              .select(ruleSelection)
              .from(postingRules)
              .where(
                and(
                  eq(postingRules.tenantId, tenantId),
                  eq(postingRules.legalEntityId, legalEntityId),
                ),
              )
              .orderBy(asc(postingRules.role), sql`${postingRules.productId} nulls first`),
          "accounting.ledger.posting_rule.list",
        )
        .pipe(Effect.map((rows) => rows.map(toRule)))

    const loadEntry = (tenantId: string, reference: string) =>
      database.transaction(async (tx) => {
        const entry = (
          await tx
            .select()
            .from(journalEntries)
            .where(
              and(eq(journalEntries.tenantId, tenantId), eq(journalEntries.reference, reference)),
            )
            .for("update")
        )[0]

        if (entry === undefined) return undefined

        const lines = await tx
          .select({
            accountId: journalLines.accountId,
            debit: journalLines.debit,
            credit: journalLines.credit,
          })
          .from(journalLines)
          .where(and(eq(journalLines.tenantId, tenantId), eq(journalLines.entryId, entry.id)))
          .orderBy(asc(journalLines.id))

        return {
          entry,
          lines: lines.map((line) => ({
            accountId: line.accountId,
            debit: normalize(line.debit ?? "0"),
            credit: normalize(line.credit ?? "0"),
          })),
        }
      }, "accounting.ledger.entry.load")

    const toEntry = (
      row: NonNullable<Effect.Success<ReturnType<typeof loadEntry>>>,
    ): LedgerEntry | undefined =>
      row.entry.legalEntityId === null ||
      row.entry.postingDate === null ||
      row.entry.number === null ||
      row.entry.postedAt === null
        ? undefined
        : {
            id: row.entry.id,
            tenantId: row.entry.tenantId,
            legalEntityId: row.entry.legalEntityId,
            number: row.entry.number,
            reference: row.entry.reference,
            postingDate: row.entry.postingDate,
            description: row.entry.description,
            sourceType: row.entry.sourceType,
            sourceId: row.entry.sourceId,
            postedAt: row.entry.postedAt.toISOString(),
            lines: row.lines,
          }

    type PreparedPosting = PostingRules & { readonly fiscalYearStartMonth: number }

    /** Locks the configuration and open period, and loads posting rules. */
    const preparePosting = (command: PostEntryCommand) =>
      database.transaction(
        async (tx): Promise<Result.Result<PreparedPosting, PostEntryOutcome>> => {
          const configuration = (
            await tx
              .select({
                postingEnabled: legalEntityAccountingConfigurations.postingEnabled,
                financialEngine: legalEntityAccountingConfigurations.financialEngine,
                fiscalYearStartMonth: legalEntityAccountingConfigurations.fiscalYearStartMonth,
              })
              .from(legalEntityAccountingConfigurations)
              .where(
                and(
                  eq(legalEntityAccountingConfigurations.tenantId, command.tenantId),
                  eq(legalEntityAccountingConfigurations.legalEntityId, command.legalEntityId),
                ),
              )
              .for("share")
          )[0]

          if (configuration === undefined) return Result.fail(PostEntryOutcome.NotConfigured())

          if (configuration.financialEngine !== "postgresql") {
            return Result.fail(PostEntryOutcome.EngineActivated())
          }

          // A shared lock on the open period makes a concurrent close wait for this posting.
          const period = (
            await tx
              .select({ id: accountingPeriods.id })
              .from(accountingPeriods)
              .where(
                and(
                  eq(accountingPeriods.tenantId, command.tenantId),
                  eq(accountingPeriods.legalEntityId, command.legalEntityId),
                  eq(accountingPeriods.status, "open"),
                  lte(accountingPeriods.startsOn, command.postingDate),
                  gte(accountingPeriods.endsOn, command.postingDate),
                ),
              )
              .for("share")
          )[0]

          if (period === undefined || !configuration.postingEnabled) {
            return Result.fail(PostEntryOutcome.PeriodNotOpen())
          }

          const rules = await tx
            .select({
              role: postingRules.role,
              accountId: postingRules.accountId,
              productId: postingRules.productId,
            })
            .from(postingRules)
            .where(
              and(
                eq(postingRules.tenantId, command.tenantId),
                eq(postingRules.legalEntityId, command.legalEntityId),
              ),
            )

          return Result.succeed({
            fiscalYearStartMonth: configuration.fiscalYearStartMonth,
            rules: new Map<PostingRole, string>(
              rules.flatMap(({ role, accountId, productId }) =>
                productId === null ? [[role, accountId] as const] : [],
              ),
            ),
            ofProduct: new Map(
              rules.flatMap(({ role, accountId, productId }) =>
                productId === null ? [] : [[`${role}:${productId}`, accountId] as const],
              ),
            ),
          })
        },
        "accounting.ledger.entry.prepare",
      )

    /** Resolves role lines to accounts, or names the first role without a posting rule. */
    const resolveLines = (
      lines: PostEntryCommand["lines"],
      { rules, ofProduct }: PostingRules,
    ): { readonly lines: AccountLine[] } | { readonly missing: PostingRole } => {
      const resolved: AccountLine[] = []

      for (const line of lines) {
        if ("accountId" in line) {
          resolved.push({ accountId: line.accountId, debit: line.debit, credit: line.credit })
          continue
        }

        const accountId =
          ofProduct.get(`${line.role}:${line.productId ?? ""}`) ?? rules.get(line.role)

        if (accountId === undefined) return { missing: line.role }
        resolved.push({ accountId, debit: line.debit, credit: line.credit })
      }

      return { lines: resolved }
    }

    /** The first account a new entry puts on a control role it must not touch, if any. */
    const controlLine = (
      command: PostEntryCommand,
      lines: ReadonlyArray<AccountLine>,
      rules: ReadonlyMap<PostingRole, string>,
    ) => {
      const control = firstControlAccountLine(command.controlRoles ?? [], lines, rules)

      return control === undefined ? undefined : PostEntryOutcome.ControlAccountLine(control)
    }

    /** A retried posting must repeat the entry it posted before. */
    const replay = (
      existing: NonNullable<Effect.Success<ReturnType<typeof loadEntry>>>,
      command: PostEntryCommand,
      lines: ReadonlyArray<AccountLine>,
    ): PostEntryOutcome => {
      const entry = toEntry(existing)

      return entry !== undefined &&
        postingKey(entry, entry.lines) === postingKey(commandPosting(command), lines)
        ? PostEntryOutcome.Posted({ entry })
        : PostEntryOutcome.IdempotencyConflict()
    }

    /** Inserts the draft entry and its lines, then posts it, which runs the balance check. */
    const insertEntry = (
      command: PostEntryCommand,
      entryId: string,
      number: string,
      lines: ReadonlyArray<AccountLine>,
    ) =>
      database
        .transaction(async (tx) => {
          await tx.insert(journalEntries).values({
            id: entryId,
            tenantId: command.tenantId,
            reference: command.reference,
            legalEntityId: command.legalEntityId,
            postingDate: command.postingDate,
            number,
            description: command.description,
            sourceType: command.source?.type ?? null,
            sourceId: command.source?.id ?? null,
          })
          await tx.insert(journalLines).values(
            lines.map((line) => ({
              tenantId: command.tenantId,
              entryId,
              accountId: line.accountId,
              debit: line.debit,
              credit: line.credit,
            })),
          )
          const postedAt = new Date()
          await tx
            .update(journalEntries)
            .set({ status: "posted", postedAt, updatedAt: postedAt })
            .where(eq(journalEntries.id, entryId))

          return PostEntryOutcome.Posted({
            entry: {
              id: entryId,
              tenantId: command.tenantId,
              legalEntityId: command.legalEntityId,
              number,
              reference: command.reference,
              postingDate: command.postingDate,
              description: command.description,
              sourceType: command.source?.type ?? null,
              sourceId: command.source?.id ?? null,
              postedAt: postedAt.toISOString(),
              lines: lines.map((line) => ({
                accountId: line.accountId,
                debit: normalize(line.debit),
                credit: normalize(line.credit),
              })),
            },
          })
        }, "accounting.ledger.entry.post")
        .pipe(
          Effect.catchIf(
            (error) => isDatabaseConstraint(error, "journal_lines_account_fkey", "23503"),
            () => Effect.succeed<PostEntryOutcome>(PostEntryOutcome.AccountMissing()),
          ),
          Effect.catchIf(
            (error) => isDatabaseConstraint(error, "migration_signed_off", "23514"),
            () => Effect.succeed<PostEntryOutcome>(PostEntryOutcome.MigrationSignedOff()),
          ),
        )

    const postEntry: GeneralLedgerStore["postEntry"] = (command) =>
      database.withTransaction(
        Effect.gen(function* () {
          const context = yield* preparePosting(command)

          if (Result.isFailure(context)) return context.failure
          const resolved = resolveLines(command.lines, context.success)

          if ("missing" in resolved) return PostEntryOutcome.RuleMissing({ role: resolved.missing })
          const existing = yield* loadEntry(command.tenantId, command.reference)

          if (existing !== undefined) return replay(existing, command, resolved.lines)
          const control = controlLine(command, resolved.lines, context.success.rules)

          if (control !== undefined) return control
          const entryId = uuidv7()

          const allocated = yield* numbering
            .allocate({
              tenantId: command.tenantId,
              scopeId: command.legalEntityId,
              documentType: "accounting.journal",
              documentId: entryId,
              documentDate: command.postingDate,
              fiscalYearStartMonth: context.success.fiscalYearStartMonth,
              prefix: "JE/",
            })
            .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

          return yield* insertEntry(command, entryId, allocated.number, resolved.lines)
        }),
        "accounting.ledger.entry.atomic",
      )

    const openingEntryId: GeneralLedgerStore["openingEntryId"] = (query) =>
      database
        .query(
          (db) =>
            db
              .select({ id: journalEntries.id })
              .from(journalEntries)
              .where(
                and(
                  eq(journalEntries.tenantId, query.tenantId),
                  eq(journalEntries.legalEntityId, query.legalEntityId),
                  eq(journalEntries.sourceType, OPENING_BALANCE_SOURCE),
                  inArray(journalEntries.status, [...POSTED_STATUSES]),
                  lte(journalEntries.postingDate, query.asOf),
                ),
              )
              .limit(1),
          "accounting.ledger.opening_entry",
        )
        .pipe(Effect.map((rows) => rows[0]?.id))

    const accountActivity: GeneralLedgerStore["accountActivity"] = (query) =>
      database
        .query(
          (db) =>
            db
              .select({
                accountId: journalLines.accountId,
                debit: sum(journalLines.debit),
                credit: sum(journalLines.credit),
              })
              .from(journalLines)
              .innerJoin(
                journalEntries,
                and(
                  eq(journalEntries.tenantId, journalLines.tenantId),
                  eq(journalEntries.id, journalLines.entryId),
                ),
              )
              .where(
                and(
                  eq(journalLines.tenantId, query.tenantId),
                  eq(journalEntries.legalEntityId, query.legalEntityId),
                  inArray(journalEntries.status, [...POSTED_STATUSES]),
                  lte(journalEntries.postingDate, query.to),
                  query.from === null ? undefined : gte(journalEntries.postingDate, query.from),
                  query.accountId === undefined
                    ? undefined
                    : eq(journalLines.accountId, query.accountId),
                ),
              )
              .groupBy(journalLines.accountId),
          "accounting.ledger.activity",
        )
        .pipe(
          Effect.map((rows) =>
            rows.map((row) => ({
              accountId: row.accountId,
              debit: normalize(row.debit ?? "0"),
              credit: normalize(row.credit ?? "0"),
            })),
          ),
        )

    const entryActivity: GeneralLedgerStore["entryActivity"] = (query) =>
      database.query(
        (db) =>
          db
            .select({
              accountId: journalLines.accountId,
              debit: sql<string>`coalesce(sum(${journalLines.debit}), 0)::numeric(24,2)::text`,
              credit: sql<string>`coalesce(sum(${journalLines.credit}), 0)::numeric(24,2)::text`,
            })
            .from(journalLines)
            .innerJoin(
              journalEntries,
              and(
                eq(journalEntries.tenantId, journalLines.tenantId),
                eq(journalEntries.id, journalLines.entryId),
              ),
            )
            .where(
              and(
                eq(journalLines.tenantId, query.tenantId),
                eq(journalEntries.legalEntityId, query.legalEntityId),
                inArray(journalEntries.id, [...query.entryIds]),
                inArray(journalEntries.status, [...POSTED_STATUSES]),
              ),
            )
            .groupBy(journalLines.accountId)
            .orderBy(asc(journalLines.accountId)),
        "accounting.ledger.entry_activity",
      )

    const ledgerLines: GeneralLedgerStore["ledgerLines"] = (query) =>
      database
        .query(
          (db) =>
            db
              .select({
                entryId: journalEntries.id,
                number: journalEntries.number,
                postingDate: journalEntries.postingDate,
                reference: journalEntries.reference,
                description: journalEntries.description,
                debit: journalLines.debit,
                credit: journalLines.credit,
              })
              .from(journalLines)
              .innerJoin(
                journalEntries,
                and(
                  eq(journalEntries.tenantId, journalLines.tenantId),
                  eq(journalEntries.id, journalLines.entryId),
                ),
              )
              .where(
                and(
                  eq(journalLines.tenantId, query.tenantId),
                  eq(journalLines.accountId, query.accountId),
                  eq(journalEntries.legalEntityId, query.legalEntityId),
                  inArray(journalEntries.status, [...POSTED_STATUSES]),
                  gte(journalEntries.postingDate, query.from),
                  lte(journalEntries.postingDate, query.to),
                ),
              )
              .orderBy(
                asc(journalEntries.postingDate),
                asc(journalEntries.number),
                asc(journalLines.id),
              ),
          "accounting.ledger.lines",
        )
        .pipe(
          Effect.map((rows) =>
            rows.map((row) => ({
              entryId: row.entryId,
              number: row.number ?? "",
              postingDate: row.postingDate ?? query.from,
              reference: row.reference,
              description: row.description,
              debit: normalize(row.debit ?? "0"),
              credit: normalize(row.credit ?? "0"),
            })),
          ),
        )

    return {
      createAccount,
      listChart,
      ensureTemplateAccounts,
      setPostingRule,
      listPostingRules,
      postEntry,
      openingEntryId,
      accountActivity,
      entryActivity,
      ledgerLines,
      lockBaseCurrency: Effect.fn("GeneralLedgerStore.lockBaseCurrency")(function* (
        tenantId: string,
        legalEntityId: string,
      ) {
        const [configuration] = yield* database.transaction(
          (tx) =>
            tx
              .select({ currency: legalEntityAccountingConfigurations.baseCurrency })
              .from(legalEntityAccountingConfigurations)
              .where(
                and(
                  eq(legalEntityAccountingConfigurations.tenantId, tenantId),
                  eq(legalEntityAccountingConfigurations.legalEntityId, legalEntityId),
                ),
              )
              .for("share"),
          "accounting.ledger.currency.lock",
        )

        return configuration?.currency
      }),
    } satisfies GeneralLedgerStore
  },
)
