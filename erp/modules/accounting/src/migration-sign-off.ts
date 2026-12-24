import { and, desc, eq, isNull, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  legalEntityAccountingConfigurations,
  migrationSignOffs,
} from "../../../../db/schema/accounting.ts"
import {
  CalendarDate,
  Database,
  InstantString,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { AccountingCapabilities } from "./capabilities.ts"
import {
  AccountingLegalEntityNotFound,
  MigrationAlreadySignedOff,
  MigrationNotSignedOff,
} from "./errors.ts"
import { GeneralLedgerService } from "./general-ledger-contract.ts"

const Note = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(500))
const EntityScope = { principal: Principal, tenantId: Uuid, legalEntityId: Uuid }

export const SignOffMigrationInput = Schema.Struct({
  ...EntityScope,
  /** The cutoff date of the migration. */
  asOf: CalendarDate,
  /** What the figures were compared with, such as the trial balance of the old system. */
  note: Note,
})

export const WithdrawMigrationSignOffInput = Schema.Struct({ ...EntityScope, reason: Note })

export const ListMigrationSignOffsInput = Schema.Struct(EntityScope)

/** That a person accepted the opening balances of a legal entity, and the figures they accepted. */
export const MigrationSignOff = Schema.Struct({
  signOffId: Uuid,
  legalEntityId: Uuid,
  asOf: CalendarDate,
  openingEntryId: Uuid,
  receivable: Schema.String,
  payable: Schema.String,
  inventory: Schema.String,
  note: Schema.String,
  signedBy: Schema.String,
  signedAt: InstantString,
  withdrawn: Schema.NullOr(
    Schema.Struct({ by: Schema.String, at: InstantString, reason: Schema.String }),
  ),
})

/** Later than any posting, to see what clearing holds in the end. */
const endOfTime = "9999-12-31"

const present = (row: typeof migrationSignOffs.$inferSelect) =>
  Schema.decodeUnknownEffect(MigrationSignOff)({
    signOffId: row.id,
    legalEntityId: row.legalEntityId,
    asOf: row.asOf,
    openingEntryId: row.openingEntryId,
    receivable: row.receivable,
    payable: row.payable,
    inventory: row.inventory,
    note: row.note,
    signedBy: row.signedBy,
    signedAt: row.createdAt.toISOString(),
    withdrawn:
      row.withdrawnAt === null
        ? null
        : { by: row.withdrawnBy, at: row.withdrawnAt.toISOString(), reason: row.withdrawnReason },
  })

/**
 * Records that the opening balances of a legal entity were accepted (ADR-0117 decision 5). While a
 * sign-off stands, nothing posts to the clearing account, so no late load changes what was signed.
 */
export const makeMigrationSignOffService = Effect.gen(function* () {
  const database = yield* Database
  const ofEntity = legalEntityCommand(yield* AuthorizationService)
  const ledger = yield* GeneralLedgerService

  const standing = (tenantId: string, legalEntityId: string) =>
    and(
      eq(migrationSignOffs.tenantId, tenantId),
      eq(migrationSignOffs.legalEntityId, legalEntityId),
      isNull(migrationSignOffs.withdrawnAt),
    )

  /** Every posting shares this row, so the figures cannot change while they are being signed. */
  const lockLedger = Effect.fnUntraced(function* (tenantId: string, legalEntityId: string) {
    const [locked] = yield* database.query(
      (db) =>
        db
          .select({ legalEntityId: legalEntityAccountingConfigurations.legalEntityId })
          .from(legalEntityAccountingConfigurations)
          .where(
            and(
              eq(legalEntityAccountingConfigurations.tenantId, tenantId),
              eq(legalEntityAccountingConfigurations.legalEntityId, legalEntityId),
            ),
          )
          .for("update"),
      "accounting.migration_sign_off.lock",
    )

    if (locked === undefined) {
      return yield* Effect.fail(new AccountingLegalEntityNotFound({ tenantId, legalEntityId }))
    }
  })

  const sign = Effect.fn("MigrationSignOffService.sign")(function* (
    input: Schema.Codec.Encoded<typeof SignOffMigrationInput>,
  ) {
    const decoded = yield* ofEntity(
      SignOffMigrationInput,
      AccountingCapabilities.migrationSignOff,
    )(input)

    const { principal, tenantId, legalEntityId, asOf, note } = decoded
    const entity = { principal, tenantId, legalEntityId }

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* lockLedger(tenantId, legalEntityId)

        const verified = yield* ledger.verifyMigrationClearing({ ...entity, asOf })
        // A load dated after the cutoff would leave clearing open again.
        yield* ledger.verifyMigrationClearing({ ...entity, asOf: endOfTime })

        const [receivable, payable, inventory] = yield* Effect.all(
          (["receivable", "payable", "inventory"] as const).map((role) =>
            ledger
              .roleBalance({ ...entity, role, asOf })
              .pipe(Effect.map(({ balance }) => balance)),
          ),
        )

        const [row] = yield* database.query(
          (db) =>
            db
              .insert(migrationSignOffs)
              .values({
                tenantId,
                legalEntityId,
                asOf,
                openingEntryId: verified.openingEntryId,
                clearingAccountId: verified.accountId,
                receivable: receivable!,
                payable: payable!,
                inventory: inventory!,
                note,
                signedBy: principal.userAccountId,
              })
              .onConflictDoNothing()
              .returning(),
          "accounting.migration_sign_off.sign",
        )

        return row === undefined
          ? yield* Effect.fail(new MigrationAlreadySignedOff({ tenantId, legalEntityId }))
          : yield* present(row)
      }),
      "accounting.migration_sign_off.transaction",
    )
  })

  /** Opens the clearing account again for a correction. The withdrawn sign-off stays on record. */
  const withdraw = Effect.fn("MigrationSignOffService.withdraw")(function* (
    input: Schema.Codec.Encoded<typeof WithdrawMigrationSignOffInput>,
  ) {
    const { principal, tenantId, legalEntityId, reason } = yield* ofEntity(
      WithdrawMigrationSignOffInput,
      AccountingCapabilities.migrationSignOff,
    )(input)

    const [row] = yield* database.query(
      (db) =>
        db
          .update(migrationSignOffs)
          .set({
            withdrawnBy: principal.userAccountId,
            withdrawnAt: sql`now()`,
            withdrawnReason: reason,
          })
          .where(standing(tenantId, legalEntityId))
          .returning(),
      "accounting.migration_sign_off.withdraw",
    )

    return row === undefined
      ? yield* Effect.fail(new MigrationNotSignedOff({ tenantId, legalEntityId }))
      : yield* present(row)
  })

  /** The sign-offs of a legal entity, the latest first, withdrawn ones included. */
  const list = Effect.fn("MigrationSignOffService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListMigrationSignOffsInput>,
  ) {
    const { tenantId, legalEntityId } = yield* ofEntity(
      ListMigrationSignOffsInput,
      AccountingCapabilities.ledgerRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(migrationSignOffs)
          .where(
            and(
              eq(migrationSignOffs.tenantId, tenantId),
              eq(migrationSignOffs.legalEntityId, legalEntityId),
            ),
          )
          .orderBy(desc(migrationSignOffs.createdAt), desc(migrationSignOffs.id)),
      "accounting.migration_sign_off.list",
    )

    return yield* Effect.forEach(rows, present)
  })

  return { sign, withdraw, list }
})

export type MigrationSignOffService = Effect.Success<typeof makeMigrationSignOffService>

export const MigrationSignOffService = Context.Service<MigrationSignOffService>(
  "tumaata/MigrationSignOffService",
)

export const MigrationSignOffLive = Layer.effect(
  MigrationSignOffService,
  makeMigrationSignOffService,
)
