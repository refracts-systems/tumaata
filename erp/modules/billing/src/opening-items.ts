import { and, eq, inArray, isNotNull } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { billingSources, invoices } from "../../../../db/schema/billing.ts"
import {
  CalendarDate,
  Database,
  type DatabaseFailure,
  FinancialMajorAmount,
  isDatabaseConstraint,
  requireExactMajorToMinor,
  TrimmedText,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  legalEntityCommand,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  type AccountingLegalEntityNotFound,
  type DocumentCurrencyMismatch,
  GeneralLedgerService,
  type PostEntryFailure,
} from "../../accounting/mod.ts"
import { type LegalEntityNotFound, type PartyNotFound, PartyService } from "../../party/mod.ts"
import { BillingCapabilities } from "./capabilities.ts"
import { type BillingDocument, InvoiceKind, isCreditNote, sideOf } from "./contract.ts"
import { makeBillingDocumentLoader } from "./document-store.ts"
import { OpeningItemAlreadyLoaded, OpeningItemConflict } from "./errors.ts"
import { makeSupplierReferences, referenceKey } from "./supplier-references.ts"

const minor = (value: string) => requireExactMajorToMinor(value, 2)

const openingFields = {
  legalEntityId: Uuid,
  kind: InvoiceKind,
  partyId: Uuid,
  /** The number the document has in the previous system. */
  number: TrimmedText(64),
  invoiceDate: CalendarDate,
  /** Null only for a credit note, which is never due. */
  dueDate: Schema.NullOr(CalendarDate),
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
  /** What is still open at the cutover, not the original total. */
  openAmount: FinancialMajorAmount,
  /** The cutover: the date the item enters the ledger. */
  openedOn: CalendarDate,
}

type OpeningFields = Schema.Schema.Type<typeof OpeningItem>

const consistent = Schema.makeFilter<OpeningFields>(
  ({ kind, invoiceDate, dueDate, openAmount, openedOn }) =>
    /[1-9]/.test(openAmount) &&
    invoiceDate <= openedOn &&
    (dueDate === null ? isCreditNote(kind) : !isCreditNote(kind) && dueDate >= invoiceDate),
  {
    expected:
      "a positive open amount, an invoice date on or before the cutover, and a due date, on or after the invoice date, unless it is a credit note",
  },
)

export const OpeningItem = Schema.Struct(openingFields)

export const LoadOpeningItemInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  /** Chosen by the caller: the same id with the same content returns the loaded item. */
  invoiceId: Uuid,
  ...openingFields,
}).check(consistent)

export const CheckOpeningItemsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  items: Schema.Array(OpeningItem.check(consistent)).check(Schema.isMaxLength(2_000)),
})

/** Why an item cannot be loaded as things stand; null when nothing speaks against it. */
export type OpeningItemProblem = "currency_mismatch" | "already_loaded" | null

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** Loads the receivables and payables that are open at a cutover (ADR-0117, BIL-OPENING-1). */
export interface BillingOpeningService {
  readonly loadItem: (
    input: Schema.Codec.Encoded<typeof LoadOpeningItemInput>,
  ) => Effect.Effect<
    BillingDocument,
    | OpeningItemConflict
    | OpeningItemAlreadyLoaded
    | DocumentCurrencyMismatch
    | LegalEntityNotFound
    | PartyNotFound
    | PostEntryFailure
    | CommonFailure
  >
  /** A dry run over many items, in their order. Nothing is written. */
  readonly checkItems: (
    input: Schema.Codec.Encoded<typeof CheckOpeningItemsInput>,
  ) => Effect.Effect<
    ReadonlyArray<OpeningItemProblem>,
    AccountingLegalEntityNotFound | CommonFailure
  >
}

export const BillingOpeningService = Context.Service<BillingOpeningService>(
  "tumaata/BillingOpeningService",
)

/** Numbers repeat between suppliers, so an opening item is named with its party. */
const itemKey = (item: Pick<OpeningFields, "legalEntityId" | "kind" | "partyId" | "number">) =>
  JSON.stringify([item.legalEntityId, item.kind, item.partyId, item.number])

const billedKey = (
  { legalEntityId, partyId }: Pick<OpeningFields, "legalEntityId" | "partyId">,
  key: string,
) => JSON.stringify([legalEntityId, partyId, key])

const currencyKey = (item: Pick<OpeningFields, "legalEntityId" | "currency">) =>
  JSON.stringify([item.legalEntityId, item.currency])

export const makeBillingOpeningService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const ledger = yield* GeneralLedgerService
  const parties = yield* PartyService
  const loadDocument = yield* makeBillingDocumentLoader
  const references = makeSupplierReferences(database)

  /** Claims the id, so two loads of it run one after the other, and reads what it holds. */
  const claim = (tenantId: string, invoiceId: string) =>
    database.transaction(async (tx) => {
      const source = { tenantId, sourceType: "billing.opening_item", sourceId: invoiceId }

      await tx.insert(billingSources).values(source).onConflictDoNothing()
      await tx
        .select()
        .from(billingSources)
        .where(
          and(
            eq(billingSources.tenantId, tenantId),
            eq(billingSources.sourceType, source.sourceType),
            eq(billingSources.sourceId, invoiceId),
          ),
        )
        .for("update")

      const [held] = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.tenantId, tenantId), eq(invoices.id, invoiceId)))

      return held
    }, "billing.opening_item.claim")

  const loaded = (tenantId: string, invoiceId: string) =>
    loadDocument(tenantId, invoiceId).pipe(
      Effect.catchTag("BillingDocumentNotFound", (error) => Effect.die(error)),
    )

  /** The item's own role against migration clearing, at the cutover (ADR-0117). */
  const postItem = (item: Schema.Schema.Type<typeof LoadOpeningItemInput>) => {
    const role = sideOf(item.kind)
    // An invoice raises a receivable; a credit note lowers it; payables are the other way round.
    const roleIsDebit = (role === "receivable") !== isCreditNote(item.kind)
    const debit = { debit: item.openAmount, credit: "0" }
    const credit = { debit: "0", credit: item.openAmount }

    return ledger.postDocumentEntry({
      principal: item.principal,
      tenantId: item.tenantId,
      legalEntityId: item.legalEntityId,
      postingDate: item.openedOn,
      reference: `billing/opening_item/${item.invoiceId}`,
      description: item.number,
      source: { type: `billing.${item.kind}`, id: item.invoiceId },
      lines: [
        { role, ...(roleIsDebit ? debit : credit) },
        { role: "migration_clearing", ...(roleIsDebit ? credit : debit) },
      ],
    })
  }

  const loadItem = Effect.fn("BillingOpeningService.loadItem")(function* (
    input: Schema.Codec.Encoded<typeof LoadOpeningItemInput>,
  ) {
    const item = yield* legalEntityCommand(authorization)(
      LoadOpeningItemInput,
      BillingCapabilities.openingItemLoad,
    )(input)

    const { principal, tenantId, legalEntityId, invoiceId } = item

    const load = Effect.gen(function* () {
      yield* ledger.checkDocumentCurrency({
        principal,
        tenantId,
        legalEntityId,
        currency: item.currency,
      })
      const held = yield* claim(tenantId, invoiceId)

      if (held !== undefined) {
        // First, so a conflict does not tell that another legal entity has this id.
        const scope = { principal, tenantId, capability: BillingCapabilities.openingItemLoad }
        yield* authorization.authorize(
          held.legalEntityId === null ? scope : { ...scope, legalEntityId: held.legalEntityId },
        )

        const same =
          itemKey(held) === itemKey(item) &&
          held.openedOn === item.openedOn &&
          held.invoiceDate === item.invoiceDate &&
          held.dueDate === item.dueDate &&
          minor(held.total) === minor(item.openAmount)

        return same
          ? yield* loaded(tenantId, invoiceId)
          : yield* Effect.fail(new OpeningItemConflict({ tenantId, invoiceId }))
      }

      yield* parties.lockDocumentParties({
        principal,
        tenantId,
        legalEntityId,
        counterpartyId: item.partyId,
      })

      const journal = yield* postItem(item)

      yield* database.query(
        (db) =>
          db.insert(invoices).values({
            id: invoiceId,
            tenantId,
            legalEntityId,
            kind: item.kind,
            partyId: item.partyId,
            number: item.number,
            invoiceDate: item.invoiceDate,
            dueDate: item.dueDate,
            openedOn: item.openedOn,
            // Tax was declared by the previous system, so only the open amount is carried.
            subtotal: item.openAmount,
            taxTotal: "0",
            total: item.openAmount,
            openAmount: item.openAmount,
            supplierReference: sideOf(item.kind) === "payable" ? item.number : null,
            journalEntryId: journal.id,
          }),
        "billing.opening_item.insert",
      )

      if (item.kind === "supplier_bill") {
        // A bill entered here and the same paper from the previous system are one debt (ADR-0259).
        yield* references.take({
          tenantId,
          legalEntityId,
          partyId: item.partyId,
          invoiceId,
          supplierReference: item.number,
          invoiceDate: item.invoiceDate,
          total: item.openAmount,
        })
      }

      return yield* loaded(tenantId, invoiceId)
    })

    return yield* database.withTransaction(load, "billing.opening_item.atomic").pipe(
      Effect.catchTag("SupplierInvoiceAlreadyBilled", () =>
        Effect.fail(new OpeningItemAlreadyLoaded({ tenantId, legalEntityId, number: item.number })),
      ),
      Effect.catchTag("DatabaseFailure", (error) =>
        Effect.fail(
          isDatabaseConstraint(error, "invoices_opening_item_key")
            ? new OpeningItemAlreadyLoaded({ tenantId, legalEntityId, number: item.number })
            : error,
        ),
      ),
    )
  })

  const checkItems = Effect.fn("BillingOpeningService.checkItems")(function* (
    input: Schema.Codec.Encoded<typeof CheckOpeningItemsInput>,
  ) {
    const { decoded, require } = yield* reachingCommand(authorization)(
      CheckOpeningItemsInput,
      BillingCapabilities.openingItemLoad,
    )(input)

    const { principal, tenantId, items } = decoded

    yield* Effect.forEach(new Set(items.map((item) => item.legalEntityId)), require, {
      discard: true,
    })

    if (items.length === 0) return []

    const currencies = new Map(items.map((item) => [currencyKey(item), item]))
    const mismatched = new Set<string>()

    for (const [key, { legalEntityId, currency }] of currencies) {
      yield* ledger
        .checkDocumentCurrency({ principal, tenantId, legalEntityId, currency })
        .pipe(
          Effect.catchTag("DocumentCurrencyMismatch", () => Effect.sync(() => mismatched.add(key))),
        )
    }

    const held = yield* database.query(
      (db) =>
        db
          .select({
            legalEntityId: invoices.legalEntityId,
            kind: invoices.kind,
            partyId: invoices.partyId,
            number: invoices.number,
          })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, tenantId),
              isNotNull(invoices.openedOn),
              inArray(invoices.number, [...new Set(items.map((item) => item.number))]),
            ),
          ),
      "billing.opening_item.held",
    )

    const taken = new Set(held.map(itemKey))

    const bills = items.filter(({ kind }) => kind === "supplier_bill")

    const billed = new Set(
      (yield* references.held(
        tenantId,
        bills.map(({ number }) => number),
      )).map((row) => billedKey(row, row.referenceKey)),
    )

    const isTaken = (item: OpeningFields) =>
      taken.has(itemKey(item)) ||
      (item.kind === "supplier_bill" && billed.has(billedKey(item, referenceKey(item.number))))

    return items.map((item): OpeningItemProblem => {
      if (mismatched.has(currencyKey(item))) return "currency_mismatch"

      return isTaken(item) ? "already_loaded" : null
    })
  })

  return { loadItem, checkItems } satisfies BillingOpeningService
})

export const BillingOpeningLive = Layer.effect(BillingOpeningService, makeBillingOpeningService)
