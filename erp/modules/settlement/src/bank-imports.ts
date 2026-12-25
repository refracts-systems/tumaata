import { and, count, desc, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  bankAccountNumbers,
  bankLineRepeats,
  bankStatementLines,
  bankStatements,
} from "../../../../db/schema/settlement.ts"
import {
  type DatabaseService,
  type DrizzleTransaction,
  isDatabaseConstraint,
  type SpreadsheetReader,
} from "../../../../framework/foundation/mod.ts"
import {
  type AuthorizationServiceContract,
  legalEntityCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  type BankFileStatement,
  readMt940,
} from "../../../../framework/modules/integrations/mod.ts"
import {
  AccountingLegalEntityNotFound,
  AccountNotFound,
  type GeneralLedgerService,
} from "../../accounting/mod.ts"
import { balanceColumns, balancesOf, requireBalanced } from "./bank-balances.ts"
import {
  type BankAccountScope,
  findRepeatedLines,
  lockBankAccount,
  type makeBankRepeats,
  storedLines,
} from "./bank-repeats.ts"
import {
  bankStatementChecksum,
  bankStatementFromRows,
  bankStatementHeader,
  maxBankStatementRows,
  type ParsedBankLine,
  parseBankStatement,
} from "./bank-statement.ts"
import { SettlementCapabilities } from "./capabilities.ts"
import {
  BankAccountScopeInput,
  type BankStatementBalances,
  ImportBankFileInput,
  ImportBankStatementInput,
  RecordBankAccountNumberInput,
} from "./contract.ts"
import { BankFileRefused, InvalidBankAccountNumber, InvalidBankStatement } from "./errors.ts"

interface NewStatement {
  readonly sourceName: string
  readonly importedBy: string
  readonly content: string
  readonly balances: Schema.Schema.Type<typeof BankStatementBalances> | undefined
}

/** Banks and people write one number with other spaces, dots, and dashes. */
const accountNumberOf = (written: string) => written.toUpperCase().replaceAll(/[\s.-]/g, "")

/** `:25:` can hold the BIC of the bank before the number. */
const accountOfFile = (written: string) => accountNumberOf(written.slice(written.indexOf("/") + 1))

/**
 * The days a statement covers. Banks date the opening balance on the day before or on the first day, so
 * the first line decides, and a statement without lines covers the day of its closing balance.
 */
const balancesOfFile = ({ opening, closing, closedOn, lines }: BankFileStatement) => {
  const days = [closedOn, ...lines.map(({ bookedOn }) => bookedOn)].toSorted()

  return { from: days[0]!, to: days.at(-1)!, opening, closing }
}

const rowsOfFile = ({ lines }: BankFileStatement) => [
  bankStatementHeader,
  ...lines.map((line) => [line.bookedOn, line.description, line.reference ?? "", line.amount]),
]

/** Why the statements of a file are not those of the account, if they are not. */
const refusalOf = (
  statements: ReadonlyArray<BankFileStatement>,
  number: string | undefined,
  currency: string,
) => {
  const accounts = new Set(statements.map(({ account }) => accountOfFile(account)))

  if (number === undefined) return "no-account-number" as const

  if (accounts.size > 1) return "several-accounts" as const

  if (!accounts.has(number)) return "another-account" as const

  return statements.some((statement) => statement.currency !== currency)
    ? ("another-currency" as const)
    : undefined
}

const insertLines = async (
  tx: DrizzleTransaction,
  scope: BankAccountScope,
  statementId: string,
  lines: ReadonlyArray<ParsedBankLine>,
) => {
  if (lines.length === 0) return

  const { tenantId } = scope
  const days = lines.map((line) => line.bookingDate)
  const earlier = await storedLines(tx, scope, days)

  const added = await tx
    .insert(bankStatementLines)
    .values(lines.map((line) => ({ ...line, tenantId, statementId })))
    .returning()

  const repeats = findRepeatedLines(
    earlier,
    added.toSorted((left, right) => left.lineNumber - right.lineNumber),
  )

  if (repeats.length === 0) return

  await tx.insert(bankLineRepeats).values(
    repeats.map(({ line, earlier: { id } }) => ({
      tenantId,
      lineId: line.id,
      earlierLineId: id,
    })),
  )
}

const insertStatement = async (
  tx: DrizzleTransaction,
  scope: BankAccountScope,
  statement: NewStatement & { readonly checksum: string },
  lines: ReadonlyArray<ParsedBankLine>,
) => {
  await lockBankAccount(tx, scope)

  const [created] = await tx
    .insert(bankStatements)
    .values({
      ...scope,
      sourceName: statement.sourceName,
      checksum: statement.checksum,
      ...balanceColumns(statement.balances),
      importedBy: statement.importedBy,
    })
    .onConflictDoNothing({
      target: [
        bankStatements.tenantId,
        bankStatements.legalEntityId,
        bankStatements.bankAccountId,
        bankStatements.checksum,
      ],
    })
    .returning()

  if (created !== undefined) {
    await insertLines(tx, scope, created.id, lines)

    return { header: created, lineCount: lines.length }
  }

  // The same content was imported before: return that statement.
  const [existing] = await tx
    .select()
    .from(bankStatements)
    .where(
      and(
        eq(bankStatements.tenantId, scope.tenantId),
        eq(bankStatements.legalEntityId, scope.legalEntityId),
        eq(bankStatements.bankAccountId, scope.bankAccountId),
        eq(bankStatements.checksum, statement.checksum),
      ),
    )

  const [total] = await tx
    .select({ lineCount: count() })
    .from(bankStatementLines)
    .where(
      and(
        eq(bankStatementLines.tenantId, scope.tenantId),
        eq(bankStatementLines.statementId, existing!.id),
      ),
    )

  return { header: existing!, lineCount: total!.lineCount }
}

/** Taking in statements, whatever file they come from, and the number that a bank's own file must name. */
export const makeBankImports = (
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
  ledger: Pick<GeneralLedgerService, "baseCurrency">,
  spreadsheets: SpreadsheetReader,
  repeats: Pick<ReturnType<typeof makeBankRepeats>, "countSuspected">,
) => {
  const ofEntity = legalEntityCommand(authorization)

  const accountFailure =
    ({ tenantId, legalEntityId }: BankAccountScope) =>
    <E>(error: E) => {
      if (isDatabaseConstraint(error, "bank_accounts_account_fkey", "23503"))
        return new AccountNotFound({ tenantId })

      return isDatabaseConstraint(error, "bank_accounts_legal_entity_fkey", "23503")
        ? new AccountingLegalEntityNotFound({ tenantId, legalEntityId })
        : error
    }

  /** Every file ends here, so each is judged by the profile of SET-BANK-1 and its balances. */
  const store = Effect.fnUntraced(function* (scope: BankAccountScope, statement: NewStatement) {
    const { content, balances } = statement
    const lines = yield* parseBankStatement(content, balances)
    yield* requireBalanced(scope.tenantId, balances, lines)
    const checksum = yield* bankStatementChecksum(content, balances)

    const { header, lineCount } = yield* database
      .transaction(
        (tx) => insertStatement(tx, scope, { ...statement, checksum }, lines),
        "settlement.bank_statement.import",
      )
      .pipe(Effect.mapError(accountFailure(scope)))

    const suspectedCount = yield* repeats.countSuspected({
      tenantId: scope.tenantId,
      statementId: header.id,
    })

    return {
      id: header.id,
      ...scope,
      sourceName: header.sourceName,
      checksum: header.checksum,
      balances: balancesOf(header),
      lineCount,
      suspectedCount,
    }
  })

  /** The CSV text of the statement file. The input schema requires exactly one format. */
  const textOf = Effect.fnUntraced(function* ({
    content = "",
    xlsx,
  }: Schema.Schema.Type<typeof ImportBankStatementInput>) {
    if (xlsx === undefined) return content

    const rows = yield* spreadsheets.readFirstSheet(xlsx, maxBankStatementRows).pipe(
      Effect.mapError(
        ({ reason }) =>
          new InvalidBankStatement({
            row: 1,
            reason:
              reason === "unreadable" ? "the workbook cannot be read" : "the workbook is too large",
          }),
      ),
    )

    return yield* bankStatementFromRows(rows)
  })

  const importBankStatement = Effect.fn("SettlementService.importBankStatement")(function* (
    input: Schema.Codec.Encoded<typeof ImportBankStatementInput>,
  ) {
    const decoded = yield* ofEntity(
      ImportBankStatementInput,
      SettlementCapabilities.bankStatementImport,
    )(input)

    const { principal, tenantId, legalEntityId, bankAccountId, sourceName, balances } = decoded

    return yield* store(
      { tenantId, legalEntityId, bankAccountId },
      {
        sourceName,
        importedBy: principal.userAccountId,
        content: yield* textOf(decoded),
        balances,
      },
    )
  })

  const numbersOf = (scope: BankAccountScope) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(bankAccountNumbers)
            .where(
              and(
                eq(bankAccountNumbers.tenantId, scope.tenantId),
                eq(bankAccountNumbers.legalEntityId, scope.legalEntityId),
                eq(bankAccountNumbers.bankAccountId, scope.bankAccountId),
              ),
            )
            .orderBy(desc(bankAccountNumbers.id)),
        "settlement.bank_account_number.list",
      )
      .pipe(
        Effect.map((rows) => ({
          bankAccountId: scope.bankAccountId,
          numbers: rows.map(({ number, recordedBy, createdAt }) => ({
            number,
            recordedBy,
            recordedAt: createdAt.toISOString(),
          })),
        })),
      )

  const listBankAccountNumbers = Effect.fn("SettlementService.listBankAccountNumbers")(function* (
    input: Schema.Codec.Encoded<typeof BankAccountScopeInput>,
  ) {
    return yield* numbersOf(
      yield* ofEntity(BankAccountScopeInput, SettlementCapabilities.reportRead)(input),
    )
  })

  const recordBankAccountNumber = Effect.fn("SettlementService.recordBankAccountNumber")(function* (
    input: Schema.Codec.Encoded<typeof RecordBankAccountNumberInput>,
  ) {
    const { principal, tenantId, legalEntityId, bankAccountId, ...given } = yield* ofEntity(
      RecordBankAccountNumberInput,
      SettlementCapabilities.bankAccountConfigure,
    )(input)

    const scope = { tenantId, legalEntityId, bankAccountId }
    const number = accountNumberOf(given.number)

    if (!/^[0-9A-Z]{5,34}$/.test(number))
      return yield* Effect.fail(new InvalidBankAccountNumber({ tenantId }))

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* database
          .transaction((tx) => lockBankAccount(tx, scope), "settlement.bank_account.lock")
          .pipe(Effect.mapError(accountFailure(scope)))

        const known = yield* numbersOf(scope)

        if (known.numbers[0]?.number === number) return known

        yield* database.query(
          (db) =>
            db
              .insert(bankAccountNumbers)
              .values({ ...scope, number, recordedBy: principal.userAccountId }),
          "settlement.bank_account_number.record",
        )

        return yield* numbersOf(scope)
      }),
      "settlement.bank_account_number.record.atomic",
    )
  })

  const importBankFile = Effect.fn("SettlementService.importBankFile")(function* (
    input: Schema.Codec.Encoded<typeof ImportBankFileInput>,
  ) {
    const { principal, tenantId, legalEntityId, bankAccountId, sourceName, content } =
      yield* ofEntity(ImportBankFileInput, SettlementCapabilities.bankStatementImport)(input)

    const scope = { tenantId, legalEntityId, bankAccountId }

    const statements = yield* readMt940(content).pipe(
      Effect.mapError(({ line, reason }) => new InvalidBankStatement({ row: line, reason })),
    )

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { numbers } = yield* numbersOf(scope)
        const currency = yield* ledger.baseCurrency(scope)
        const reason = refusalOf(statements, numbers[0]?.number, currency)

        if (reason !== undefined)
          return yield* Effect.fail(new BankFileRefused({ tenantId, reason }))

        return {
          statements: yield* Effect.forEach(statements, (statement) =>
            Effect.flatMap(bankStatementFromRows(rowsOfFile(statement)), (text) =>
              store(scope, {
                sourceName,
                importedBy: principal.userAccountId,
                content: text,
                balances: balancesOfFile(statement),
              }),
            ),
          ),
        }
      }),
      "settlement.bank_file.import",
    )
  })

  return { importBankStatement, importBankFile, listBankAccountNumbers, recordBankAccountNumber }
}
