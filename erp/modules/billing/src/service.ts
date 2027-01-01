import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  min,
  or,
  sql,
  sum,
} from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  importedArtifacts,
  invoiceLines,
  invoices,
  invoiceSettlements,
} from "../../../../db/schema/billing.ts"
import {
  Database,
  DatabaseFailure,
  addDays,
  createDocumentSnapshot,
  isDatabaseConstraint,
  formatSignedMinor,
  requireExactMajorToMinor,
  sha256Hex,
  uuidv7,
  describedLine,
} from "../../../../framework/foundation/mod.ts"
import type { Principal as PrincipalSchema } from "../../../../framework/modules/auth/mod.ts"
import { ApprovalService } from "../../../../framework/modules/approvals/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  legalEntityCommand,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { NumberingService } from "../../../../framework/modules/numbering/mod.ts"
import { MessagingService } from "../../../../framework/modules/messaging/mod.ts"
import { GeneralLedgerService, type LedgerLineInput } from "../../accounting/mod.ts"
import { LegalEntityDayService, PartyService } from "../../party/mod.ts"
import { ProductService } from "../../product/mod.ts"
import {
  OrderReceiptsReader,
  PurchaseDocumentService,
  PurchaseOrderInvalidState,
} from "../../procurement/mod.ts"
import {
  type OrderFulfillment,
  SalesDocumentService,
  SalesOrderInvalidState,
} from "../../sales/mod.ts"
import { TaxService, UndeliveredTaxReader } from "../../tax/mod.ts"
import { BillingCapabilities } from "./capabilities.ts"
import { BillingInvoiceIssuedEvent, BillingInvoiceIssuedEventPayload } from "./events.ts"
import { makeBillExceptions } from "./bill-exceptions.ts"
import { makeBillHolds } from "./bill-holds.ts"
import { BillPayableTerms } from "./bill-terms.ts"
import { makeMissingGoods } from "./missing-goods.ts"
import { makeOrdersOfBills, ORDER, SUPPLIER_ACCOUNT } from "./bill-orders.ts"
import { creditShare, joinMatches, matchBill } from "./matching.ts"
import { makeSourceLock } from "./sources.ts"
import { makeSupplierReferences } from "./supplier-references.ts"
import { makeCombinedProposals } from "./combined-proposals.ts"
import {
  makeReturnCredits,
  RETURN_SOURCE,
  returnCreditDue,
  splitOverInvoices,
} from "./return-credits.ts"
import { decideSettlement, SettlementDecision } from "./settlement-decision.ts"
import {
  ApplyCreditInput,
  ReleaseSettlementInput,
  ApplySettlementInput,
  BilledQuantitiesInput,
  BillToleranceInput,
  ConfigureBillToleranceInput,
  ConfigureBillLookalikeRulesInput,
  CheckSupplierInvoiceInput,
  BillLookalikesInput,
  BillExceptionsInput,
  ClearMissingGoodsInput,
  EndBillExceptionInput,
  SetBillExceptionInput,
  HeldBillsInput,
  MissingGoodsClearingInput,
  MissingGoodsInput,
  RequestMissingGoodsInput,
  TakeBackMissingGoodsInput,
  BillPurchaseOrderInput,
  BillPurchaseOrdersInput,
  RequestBillVarianceInput,
  CounterpartyTradeInput,
  type BillingDocument,
  BillingService,
  CreditInvoiceInput,
  CreditReturnInput,
  GetBillingDocumentInput,
  PrintBillingDocumentInput,
  type InvoiceKind,
  InvoiceSalesOrderInput,
  PostCombinedInvoiceInput,
  ProposeCombinedInvoicesInput,
  GetImportedArtifactInput,
  ImportArtifactInput,
  isCreditNote,
  ListBillingDocumentsInput,
  ListOpenItemsInput,
  LargestInvoicesInput,
  NetSalesInput,
  type DocumentFacts,
  FindReferencesInput,
  NumberLookupInput,
  BillingStageInput,
  PipelineFactsInput,
  type PrintedDocument,
  sideOf,
} from "./contract.ts"
import {
  BillDueBeforeItsDate,
  BillLineNotOnOrder,
  BillOrdersOfOneSupplier,
  BillingDocumentNotFound,
  CreditExceedsInvoice,
  DocumentNotIssuedHere,
  ImportedArtifactConflict,
  ImportedArtifactNotFound,
  InvoiceIssuanceFactsMissing,
  InvoiceIssuanceConflict,
  CombinedInvoiceChanged,
  CreditNotApplicable,
  NothingToCredit,
  NothingToInvoice,
  SettlementConflict,
  BillingDocumentIdInUse,
  SettlementExceedsOpenAmount,
} from "./errors.ts"
import { makeBillingDocumentLoader } from "./document-store.ts"
import { InvoiceDocumentPayload, InvoiceDocumentSnapshot } from "./document.ts"
import { makeInvoiceFormPrinter } from "./render-form.ts"
import { BillingInvoiceLayout } from "./print-layout.ts"
import {
  PrintLayoutNotFound,
  type ResolveLayoutInput,
} from "../../../../framework/modules/print-layouts/mod.ts"

type Principal = Schema.Schema.Type<typeof PrincipalSchema>

type LedgerLine = Schema.Schema.Type<typeof LedgerLineInput>

const minor = (value: string) => requireExactMajorToMinor(value, 2)
const major = (value: bigint) => formatSignedMinor(value, 2)
const normalize = (value: string) => major(minor(value))

const prefixes: Record<InvoiceKind, string> = {
  customer_invoice: "INV/",
  customer_credit_note: "CN/",
  supplier_bill: "BILL/",
  supplier_credit_note: "DN/",
}

/** The date a document entered the ledger: an opening item did at the cutover (BIL-OPENING-2). */
const ledgerDate = sql`coalesce(${invoices.openedOn}, ${invoices.invoiceDate})`

/** The kinds a receivable or payable side holds, for open-item queries. */
const kindsOf = (side: "receivable" | "payable"): InvoiceKind[] =>
  side === "receivable"
    ? ["customer_invoice", "customer_credit_note"]
    : ["supplier_bill", "supplier_credit_note"]

export type DraftLine = {
  readonly productId: string | null
  readonly description: string
  readonly quantity: string
  readonly unitPrice: string
  readonly taxCodeId: string | null
  readonly sourceLineId: string | null
  /** On a document that joins several orders: what this line charges (BIL-MONTH-1, BIL-BILL-7). */
  readonly charges?: { readonly orderId: string; readonly deliveryId?: string }
  /** Supplier documents: the received value this line clears from goods received not invoiced. */
  readonly matchedValue?: string
}

export type DraftDocument = {
  readonly principal: Principal
  readonly tenantId: string
  readonly invoiceId: string
  readonly legalEntityId: string
  readonly kind: InvoiceKind
  readonly partyId: string
  readonly invoiceDate: string
  /** Of a supplier bill; a customer invoice has it in its issuance. */
  readonly dueDate?: string
  /** The date whose tax rates apply; the invoice date unless a credit note keeps the original's. */
  readonly taxDate?: string
  readonly sourceType: string | null
  readonly sourceId: string | null
  readonly creditedInvoiceId: string | null
  readonly supplierReference: string | null
  readonly lines: ReadonlyArray<DraftLine>
  readonly issuance?:
    | (Pick<Schema.Schema.Type<typeof InvoiceDocumentPayload>, "issuerName" | "customerName"> &
        Required<
          Pick<
            Schema.Schema.Type<typeof InvoiceDocumentPayload>,
            "billingAddress" | "currency" | "originalTerms"
          >
        >)
    | undefined
  /** What the rules of print layouts read about the customer of an invoice (BIL-PRINT-1). */
  readonly layoutFacts?: Pick<
    Schema.Schema.Type<typeof ResolveLayoutInput>,
    "customerGroupId" | "language"
  >
  /** Ledger lines for the computed subtotal, tax, and total. */
  readonly journal: (amounts: {
    readonly subtotal: string
    readonly taxTotal: string
    readonly total: string
    readonly matched: string
  }) => ReadonlyArray<LedgerLine>
}

/** Goods received not invoiced takes every unit at the purchase price; the rest is price variance. */
const supplierBillJournal: DraftDocument["journal"] = ({ subtotal, taxTotal, total, matched }) => {
  const variance = minor(subtotal) - minor(matched)

  return [
    { role: "goods_received_not_invoiced", debit: matched, credit: "0" },
    variance >= 0n
      ? { role: "purchase_price_variance", debit: major(variance), credit: "0" }
      : { role: "purchase_price_variance", debit: "0", credit: major(-variance) },
    { role: "input_tax", debit: taxTotal, credit: "0" },
    { role: "payable", debit: "0", credit: total },
  ]
}

/** A credit note reverses its document's revenue and tax, or its payable and receipt value. */
const creditJournal =
  (receivable: boolean): DraftDocument["journal"] =>
  ({ subtotal, taxTotal, total, matched }) => {
    if (receivable) {
      return [
        { role: "revenue", debit: subtotal, credit: "0" },
        { role: "output_tax", debit: taxTotal, credit: "0" },
        { role: "receivable", debit: "0", credit: total },
      ]
    }

    // Mirror the bill: goods received not invoiced returns at its cleared value, and the price
    // variance the bill booked reverses.
    const variance = minor(subtotal) - minor(matched)

    return [
      { role: "payable", debit: total, credit: "0" },
      { role: "goods_received_not_invoiced", debit: "0", credit: matched },
      variance >= 0n
        ? { role: "purchase_price_variance", debit: "0", credit: major(variance) }
        : { role: "purchase_price_variance", debit: major(-variance), credit: "0" },
      { role: "input_tax", debit: "0", credit: taxTotal },
    ]
  }

/** Credit lines copy the credited lines' prices and taxes; quantities stay within what is left. */
const creditLinesFor = (
  invoice: BillingDocument,
  requested: ReadonlyArray<{ readonly invoiceLineId: string; readonly quantity: string }>,
  credited: ReadonlyMap<string, bigint>,
  creditedMatched: ReadonlyMap<string, bigint>,
):
  | { readonly lines: DraftLine[] }
  | { readonly invoiceLineId: string; readonly available: bigint } => {
  const byId = new Map(invoice.lines.map((line) => [line.id, line]))
  const lines: DraftLine[] = []

  for (const request of requested) {
    const line = byId.get(request.invoiceLineId)

    const available =
      line === undefined ? 0n : BigInt(line.quantity) - (credited.get(line.id) ?? 0n)

    if (line === undefined || BigInt(request.quantity) > available) {
      return { invoiceLineId: request.invoiceLineId, available }
    }

    lines.push({
      productId: line.productId,
      description: line.description,
      quantity: request.quantity,
      unitPrice: line.unitPrice,
      taxCodeId: line.taxCodeId,
      sourceLineId: line.id,
      matchedValue: major(creditShare(line, BigInt(request.quantity), credited, creditedMatched)),
    })
  }

  return { lines }
}

const issuedHere = ({ tenantId, id, openedOn }: BillingDocument) =>
  openedOn === undefined
    ? Effect.void
    : Effect.fail(new DocumentNotIssuedHere({ tenantId, invoiceId: id }))

type SupplierBill = Schema.Schema.Type<typeof BillPurchaseOrdersInput>

type Reach = Effect.Success<ReturnType<ReturnType<ReturnType<typeof reachingCommand>>>>

export const makeBillingService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const readsEntity = legalEntityCommand(authorization)
  const reaching = reachingCommand(authorization)
  const ledger = yield* GeneralLedgerService
  const numbering = yield* NumberingService
  const tax = yield* TaxService
  const sales = yield* SalesDocumentService
  const products = yield* ProductService
  const parties = yield* PartyService
  const purchasing = yield* PurchaseDocumentService
  const approvals = yield* ApprovalService
  const messaging = yield* MessagingService
  const invoiceLayout = yield* BillingInvoiceLayout
  const forms = yield* makeInvoiceFormPrinter
  const loadDocument = yield* makeBillingDocumentLoader

  const existing = (tenantId: string, invoiceId: string) =>
    loadDocument(tenantId, invoiceId).pipe(
      Effect.map((document): BillingDocument | undefined => document),
      Effect.catchTag("BillingDocumentNotFound", () => Effect.succeed(undefined)),
    )

  /** A retry repeats what names the document; anything else under its id is another document. */
  const requireSameDocument = (posted: BillingDocument, same: boolean) =>
    same
      ? Effect.void
      : Effect.fail(new BillingDocumentIdInUse({ tenantId: posted.tenantId, invoiceId: posted.id }))

  const requireSameBillDocument = (
    posted: BillingDocument,
    bill: SupplierBill,
    orderIds: ReadonlyArray<string>,
  ) =>
    requireSameDocument(
      posted,
      posted.kind === "supplier_bill" &&
        orderIds.join() ===
          bill.orders
            .map(({ purchaseOrderId }) => purchaseOrderId)
            .toSorted()
            .join() &&
        posted.invoiceDate === bill.billDate &&
        posted.supplierReference === bill.supplierReference &&
        (bill.dueDate === undefined || posted.dueDate === bill.dueDate),
    )

  const payableTerms = yield* BillPayableTerms

  /** The day the paper names, or the one that the supplier's terms give today (BIL-BILL-8). */
  const dueDateOf = Effect.fnUntraced(function* (bill: SupplierBill, partyId: string) {
    const { tenantId, billDate, dueDate } = bill

    if (dueDate === undefined) {
      const { netDays } = yield* payableTerms.read(tenantId, partyId)

      return addDays(billDate, netDays)
    }

    if (dueDate < billDate) {
      return yield* Effect.fail(new BillDueBeforeItsDate({ tenantId, billDate, dueDate }))
    }

    return dueDate
  })

  const lockSource = makeSourceLock(database)
  const ordersOfBills = makeOrdersOfBills(database)

  /** A column of the lines already billed per source line by documents of the given kind. */
  const billedSums = (
    tenantId: string,
    kind: InvoiceKind,
    sourceLineIds: string[],
    column: typeof invoiceLines.quantity | typeof invoiceLines.matchedValue,
    parse: (value: string) => bigint,
  ) =>
    sourceLineIds.length === 0
      ? Effect.succeed(new Map<string, bigint>())
      : database
          .query(
            (db) =>
              db
                .select({
                  sourceLineId: invoiceLines.sourceLineId,
                  total: sum(column),
                })
                .from(invoiceLines)
                .innerJoin(
                  invoices,
                  and(
                    eq(invoices.tenantId, invoiceLines.tenantId),
                    eq(invoices.id, invoiceLines.invoiceId),
                  ),
                )
                .where(
                  and(
                    eq(invoiceLines.tenantId, tenantId),
                    eq(invoices.kind, kind),
                    inArray(invoiceLines.sourceLineId, sourceLineIds),
                  ),
                )
                .groupBy(invoiceLines.sourceLineId),
            "billing.billed_sums",
          )
          .pipe(
            Effect.map(
              (rows) => new Map(rows.map((row) => [row.sourceLineId!, parse(row.total ?? "0")])),
            ),
          )

  const billedQuantities = (tenantId: string, kind: InvoiceKind, sourceLineIds: string[]) =>
    billedSums(tenantId, kind, sourceLineIds, invoiceLines.quantity, BigInt)

  const billedMatchedValues = (tenantId: string, kind: InvoiceKind, sourceLineIds: string[]) =>
    billedSums(tenantId, kind, sourceLineIds, invoiceLines.matchedValue, minor)

  const exceptions = makeBillExceptions(database, yield* LegalEntityDayService)
  const references = makeSupplierReferences(database, exceptions.current)
  const receipts = yield* OrderReceiptsReader
  const holds = makeBillHolds(database, approvals, receipts)
  const missingGoods = makeMissingGoods(database, approvals, receipts, ledger)
  const readUndelivered = yield* UndeliveredTaxReader
  const returnCredits = makeReturnCredits(database)
  const combinedProposals = makeCombinedProposals(database, sales)

  /** Order quantity on invoices, less what a return credited: that is owed or done with again. */
  const netInvoiced = Effect.fnUntraced(function* (tenantId: string, orderLineIds: string[]) {
    const invoiced = yield* billedQuantities(tenantId, "customer_invoice", orderLineIds)
    const credited = yield* returnCredits.quantities(tenantId, orderLineIds)

    return new Map(
      [...invoiced].map(([lineId, quantity]) => [lineId, quantity - (credited.get(lineId) ?? 0n)]),
    )
  })

  /** Computes tax, numbers, posts, and stores a document in the caller's transaction. */
  const post = (draft: DraftDocument) =>
    Effect.gen(function* () {
      const direction = sideOf(draft.kind) === "receivable" ? "sales" : "purchase"

      const priced = draft.lines.map((line, index) => ({
        ...line,
        key: String(index),
        netAmount: major(minor(line.unitPrice) * BigInt(line.quantity)),
      }))

      const computed = yield* tax.computeTax({
        principal: draft.principal,
        tenantId: draft.tenantId,
        direction,
        date: draft.taxDate ?? draft.invoiceDate,
        lines: priced.map((line) => ({
          key: line.key,
          base: line.netAmount,
          taxCodeId: line.taxCodeId,
        })),
      })

      const taxByKey = new Map(computed.lines.map((line) => [line.key, line.tax]))
      const subtotal = major(priced.reduce((sum, line) => sum + minor(line.netAmount), 0n))
      const taxTotal = computed.totalTax
      const total = major(minor(subtotal) + minor(taxTotal))
      const matched = major(priced.reduce((sum, line) => sum + minor(line.matchedValue ?? "0"), 0n))

      const allocated = yield* numbering
        .allocate({
          tenantId: draft.tenantId,
          scopeId: draft.legalEntityId,
          documentType: `billing.${draft.kind}`,
          documentId: draft.invoiceId,
          documentDate: draft.invoiceDate,
          prefix: prefixes[draft.kind],
        })
        .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

      const postedLines = priced.map((line) => ({
        tenantId: draft.tenantId,
        invoiceId: draft.invoiceId,
        productId: line.productId,
        description: line.description,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        netAmount: line.netAmount,
        taxCodeId: line.taxCodeId,
        taxAmount: taxByKey.get(line.key)!,
        sourceLineId: line.sourceLineId,
        matchedValue: line.matchedValue ?? "0",
        ...line.charges,
      }))

      const issuedSnapshot =
        draft.issuance === undefined
          ? null
          : yield* createDocumentSnapshot({
              snapshotId: uuidv7(),
              tenantId: draft.tenantId,
              source: { owner: "billing", type: "customer_invoice", id: draft.invoiceId },
              capturedAt: new Date().toISOString(),
              schemaVersion: 2,
              payload: yield* Schema.decodeUnknownEffect(InvoiceDocumentPayload)({
                ...draft.issuance,
                number: allocated.number,
                invoiceDate: draft.invoiceDate,
                legalEntityId: draft.legalEntityId,
                partyId: draft.partyId,
                subtotal,
                taxTotal,
                total,
                lines: postedLines,
              }),
            }).pipe(Effect.catchTag("DocumentHashFailure", Effect.die))

      // A customer invoice keeps the layout it was issued with, so a reprint is the same (BIL-PRINT-1).
      const printLayoutVersionId =
        draft.kind === "customer_invoice"
          ? yield* invoiceLayout.resolvedVersionId({
              tenantId: draft.tenantId,
              legalEntityId: draft.legalEntityId,
              partyId: draft.partyId,
              customerGroupId: draft.layoutFacts?.customerGroupId ?? null,
              language: draft.layoutFacts?.language ?? null,
            })
          : null

      const journal = yield* ledger.postDocumentEntry({
        principal: draft.principal,
        tenantId: draft.tenantId,
        legalEntityId: draft.legalEntityId,
        postingDate: draft.invoiceDate,
        reference: `billing/${draft.kind}/${draft.invoiceId}`,
        description: `${allocated.number}`,
        source: { type: `billing.${draft.kind}`, id: draft.invoiceId },
        lines: draft
          .journal({ subtotal, taxTotal, total, matched })
          .filter((line) => minor(line.debit) > 0n || minor(line.credit) > 0n),
      })

      yield* database.transaction(async (tx) => {
        await tx.insert(invoices).values({
          id: draft.invoiceId,
          tenantId: draft.tenantId,
          legalEntityId: draft.legalEntityId,
          kind: draft.kind,
          partyId: draft.partyId,
          number: allocated.number,
          invoiceDate: draft.invoiceDate,
          dueDate: draft.dueDate ?? draft.issuance?.originalTerms.dueDate,
          issuedSnapshot,
          subtotal,
          taxTotal,
          total,
          openAmount: total,
          sourceType: draft.sourceType,
          sourceId: draft.sourceId,
          creditedInvoiceId: draft.creditedInvoiceId,
          supplierReference: draft.supplierReference,
          printLayoutVersionId,
          journalEntryId: journal.id,
        })
        await tx.insert(invoiceLines).values(postedLines)
      }, "billing.document.insert")

      return yield* loadDocument(draft.tenantId, draft.invoiceId).pipe(
        Effect.catchTag("BillingDocumentNotFound", (error) => Effect.die(error)),
      )
    })

  /**
   * Applies `amount` of `source` to an open document on `settledOn`; replaying the same source is
   * a no-op.
   */
  const settle = (
    tenantId: string,
    invoiceId: string,
    amount: bigint,
    source: { readonly type: string; readonly id: string },
    settledOn: string,
  ) =>
    Effect.gen(function* () {
      const document = yield* loadDocument(tenantId, invoiceId, true)

      const prior = (yield* database.query(
        (db) =>
          db
            .select({ amount: invoiceSettlements.amount })
            .from(invoiceSettlements)
            .where(
              and(
                eq(invoiceSettlements.tenantId, tenantId),
                eq(invoiceSettlements.invoiceId, invoiceId),
                eq(invoiceSettlements.sourceType, source.type),
                eq(invoiceSettlements.sourceId, source.id),
              ),
            ),
        "billing.settlement.lookup",
      ))[0]

      const decision = decideSettlement({
        open: minor(document.openAmount),
        amount,
        prior: prior === undefined ? undefined : minor(prior.amount),
      })

      if (SettlementDecision.$is("Replay")(decision)) return document

      if (SettlementDecision.$is("Conflict")(decision)) {
        return yield* Effect.fail(
          new SettlementConflict({ tenantId, invoiceId, sourceId: source.id }),
        )
      }

      if (SettlementDecision.$is("ExceedsOpenAmount")(decision)) {
        return yield* Effect.fail(
          new SettlementExceedsOpenAmount({
            tenantId,
            invoiceId,
            openAmount: document.openAmount,
            requested: major(amount),
          }),
        )
      }

      const openAmount = major(decision.openAfter)
      yield* database.transaction(async (tx) => {
        await tx.insert(invoiceSettlements).values({
          tenantId,
          invoiceId,
          sourceType: source.type,
          sourceId: source.id,
          amount: major(amount),
          settledOn,
        })
        await tx
          .update(invoices)
          .set({ openAmount })
          .where(and(eq(invoices.tenantId, tenantId), eq(invoices.id, invoiceId)))
      }, "billing.settlement.apply")

      return { ...document, openAmount }
    })

  type IssueInput = Pick<
    Schema.Schema.Type<typeof InvoiceSalesOrderInput>,
    "principal" | "tenantId" | "invoiceId" | "invoiceDate"
  >

  type InvoiceSource = { readonly type: "sales.order" | "sales.customer"; readonly id: string }

  const captureOrderIssuance = Effect.fn("Billing.captureOrderIssuance")(function* (
    input: IssueInput,
    order: OrderFulfillment,
  ) {
    const { currency, receivableTerms } = order

    if (currency === undefined) return undefined

    yield* ledger.checkDocumentCurrency({
      principal: input.principal,
      tenantId: input.tenantId,
      legalEntityId: order.legalEntityId,
      currency,
    })

    if (receivableTerms === undefined) {
      return yield* Effect.fail(new InvoiceIssuanceFactsMissing({ reason: "payment_terms" }))
    }

    const documentParties = yield* parties.lockDocumentParties({
      principal: input.principal,
      tenantId: input.tenantId,
      legalEntityId: order.legalEntityId,
      counterpartyId: order.partyId,
      includeBillingAddress: true,
    })

    const { issuer, counterparty, billingAddress, documentLanguage } = documentParties

    if (billingAddress == null) {
      return yield* Effect.fail(new InvoiceIssuanceFactsMissing({ reason: "billing_address" }))
    }

    return {
      documentLanguage,
      facts: {
        currency,
        billingAddress,
        issuerName: issuer.name,
        customerName: counterparty.name,
        originalTerms: {
          ...receivableTerms,
          source: "order" as const,
          dueDate: addDays(input.invoiceDate, receivableTerms.netDays),
        },
      },
    }
  })

  const replayInvoice = Effect.fn("Billing.replayInvoice")(function* (
    input: IssueInput,
    source: InvoiceSource,
    require: (legalEntityId: string | null) => Effect.Effect<void, AuthorizationDenied>,
  ) {
    if (input.invoiceId === undefined) return undefined

    yield* lockSource(input.tenantId, "billing.customer_invoice", input.invoiceId)
    const posted = yield* existing(input.tenantId, input.invoiceId)

    if (posted === undefined) return undefined

    // First, so a conflict does not tell that another legal entity has this id.
    yield* require(posted.legalEntityId)

    if (
      posted.kind !== "customer_invoice" ||
      posted.sourceType !== source.type ||
      posted.sourceId !== source.id ||
      posted.invoiceDate !== input.invoiceDate
    ) {
      return yield* Effect.fail(new InvoiceIssuanceConflict({}))
    }

    return posted
  })

  /** Posts a customer invoice with the facts of an order, and says that it was issued. */
  const issueInvoice = Effect.fnUntraced(function* (
    input: IssueInput,
    order: OrderFulfillment,
    source: InvoiceSource,
    lines: ReadonlyArray<DraftLine>,
  ) {
    const issuance = yield* captureOrderIssuance(input, order)

    const document = yield* post({
      principal: input.principal,
      tenantId: input.tenantId,
      invoiceId: input.invoiceId ?? uuidv7(),
      legalEntityId: order.legalEntityId,
      kind: "customer_invoice",
      partyId: order.partyId,
      invoiceDate: input.invoiceDate,
      sourceType: source.type,
      sourceId: source.id,
      creditedInvoiceId: null,
      supplierReference: null,
      lines,
      issuance: issuance?.facts,
      layoutFacts: {
        customerGroupId: order.customerGroupId,
        language: issuance?.documentLanguage ?? null,
      },
      journal: ({ subtotal, taxTotal, total }) => [
        { role: "receivable", debit: total, credit: "0" },
        { role: "revenue", debit: "0", credit: subtotal },
        { role: "output_tax", debit: "0", credit: taxTotal },
      ],
    })

    const payload = yield* Schema.decodeUnknownEffect(BillingInvoiceIssuedEventPayload)({
      invoiceId: document.id,
      legalEntityId: document.legalEntityId,
      partyId: document.partyId,
    })

    yield* messaging.append({
      eventId: uuidv7(),
      eventType: BillingInvoiceIssuedEvent.id,
      eventVersion: BillingInvoiceIssuedEvent.version,
      tenantId: input.tenantId,
      aggregateType: BillingInvoiceIssuedEvent.aggregateType,
      aggregateId: document.id,
      commandId: `billing.invoice.issue:${document.id}`,
      correlationId: `billing.invoice:${document.id}`,
      causationId: null,
      idempotencyKey: document.id,
      actorPrincipalId: input.principal.userAccountId,
      occurredAt: new Date().toISOString(),
      payload,
      legalEntityId: document.legalEntityId,
    })

    return document
  })

  const invoiceSalesOrder = Effect.fn("BillingService.invoiceSalesOrder")(function* (
    input: Schema.Codec.Encoded<typeof InvoiceSalesOrderInput>,
  ) {
    const { decoded, require } = yield* reaching(
      InvoiceSalesOrderInput,
      BillingCapabilities.customerInvoiceCreate,
    )(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const source = { type: "sales.order", id: decoded.orderId } as const
        const replay = yield* replayInvoice(decoded, source, require)

        if (replay !== undefined) return replay

        yield* lockSource(decoded.tenantId, "sales.order", decoded.orderId)

        const order = yield* sales.getFulfillment({
          principal: decoded.principal,
          tenantId: decoded.tenantId,
          orderId: decoded.orderId,
        })

        yield* require(order.legalEntityId)

        if (order.status !== "confirmed") {
          return yield* Effect.fail(
            new SalesOrderInvalidState({
              tenantId: decoded.tenantId,
              orderId: decoded.orderId,
              status: order.status,
            }),
          )
        }

        const invoiced = yield* netInvoiced(
          decoded.tenantId,
          order.lines.map((line) => line.orderLineId),
        )

        // Bill what the order's basis lets us charge and nobody was charged for yet.
        const billable = order.lines.flatMap((line) => {
          const quantity = BigInt(line.chargeable) - (invoiced.get(line.orderLineId) ?? 0n)

          return quantity > 0n ? [{ line, quantity }] : []
        })

        if (billable.length === 0) {
          return yield* Effect.fail(
            new NothingToInvoice({ tenantId: decoded.tenantId, sourceId: decoded.orderId }),
          )
        }

        const lines: DraftLine[] = []

        for (const { line, quantity } of billable) {
          const product = yield* products.getProduct({
            principal: decoded.principal,
            tenantId: decoded.tenantId,
            productId: line.productId,
          })

          lines.push({
            productId: line.productId,
            description: describedLine(`${product.code} ${product.name}`, line.description),
            quantity: quantity.toString(),
            unitPrice: line.unitPrice,
            taxCodeId: line.taxCodeId,
            sourceLineId: line.orderLineId,
          })
        }

        return yield* issueInvoice(decoded, order, source, lines)
      }),
      "billing.customer_invoice.atomic",
    )
  })

  const proposeCombinedInvoices = Effect.fn("BillingService.proposeCombinedInvoices")(function* (
    input: Schema.Codec.Encoded<typeof ProposeCombinedInvoicesInput>,
  ) {
    const decoded = yield* readsEntity(
      ProposeCombinedInvoicesInput,
      BillingCapabilities.customerInvoiceCreate,
    )(input)

    const { proposals, leftOut } = yield* combinedProposals(decoded)

    return { proposals: proposals.map(({ proposal }) => proposal), leftOut }
  })

  const postCombinedInvoice = Effect.fn("BillingService.postCombinedInvoice")(function* (
    input: Schema.Codec.Encoded<typeof PostCombinedInvoiceInput>,
  ) {
    const { decoded, require } = yield* reaching(
      PostCombinedInvoiceInput,
      BillingCapabilities.customerInvoiceCreate,
    )(input)

    const { principal, tenantId, customerId, legalEntityId, fingerprint } = decoded

    const shown = combinedProposals(decoded).pipe(
      Effect.flatMap(({ proposals }) => {
        const found = proposals.find(({ proposal }) => proposal.fingerprint === fingerprint)

        return found === undefined
          ? Effect.fail(new CombinedInvoiceChanged({ tenantId, customerId }))
          : Effect.succeed(found)
      }),
    )

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const source = { type: "sales.customer", id: customerId } as const
        const replay = yield* replayInvoice(decoded, source, require)

        if (replay !== undefined) return replay

        yield* require(legalEntityId)

        // The orders are locked in one order; only then is what they still owe final.
        const { proposal: before } = yield* shown

        for (const orderId of [...new Set(before.lines.map((line) => line.orderId))].toSorted()) {
          yield* lockSource(tenantId, "sales.order", orderId)
        }

        const { proposal, order } = yield* shown

        const lines = yield* Effect.forEach(proposal.lines, (line) =>
          products.getProduct({ principal, tenantId, productId: line.productId }).pipe(
            Effect.map(({ code, name }): DraftLine => ({
              productId: line.productId,
              description: `${describedLine(`${code} ${name}`, line.description)} (${line.deliveryNumber})`,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              taxCodeId: line.taxCodeId,
              sourceLineId: line.orderLineId,
              charges: { orderId: line.orderId, deliveryId: line.deliveryId },
            })),
          ),
        )

        return yield* issueInvoice(decoded, { ...order, legalEntityId }, source, lines)
      }),
      "billing.combined_invoice.atomic",
    )
  })

  /** Supplier-credited quantity per purchase order line, through the bill lines it credits. */
  const creditedPurchaseQuantities = (tenantId: string, purchaseOrderLineIds: string[]) => {
    const billLines = alias(invoiceLines, "bill_lines")

    return purchaseOrderLineIds.length === 0
      ? Effect.succeed(new Map<string, bigint>())
      : database
          .query(
            (db) =>
              db
                .select({ lineId: billLines.sourceLineId, quantity: sum(invoiceLines.quantity) })
                .from(invoiceLines)
                .innerJoin(
                  invoices,
                  and(
                    eq(invoices.tenantId, invoiceLines.tenantId),
                    eq(invoices.id, invoiceLines.invoiceId),
                  ),
                )
                .innerJoin(
                  billLines,
                  and(
                    eq(billLines.tenantId, invoiceLines.tenantId),
                    eq(billLines.id, invoiceLines.sourceLineId),
                  ),
                )
                .where(
                  and(
                    eq(invoiceLines.tenantId, tenantId),
                    eq(invoices.kind, "supplier_credit_note"),
                    inArray(billLines.sourceLineId, purchaseOrderLineIds),
                  ),
                )
                .groupBy(billLines.sourceLineId),
            "billing.supplier_credited_quantities",
          )
          .pipe(
            Effect.map(
              (rows) => new Map(rows.map((row) => [row.lineId!, BigInt(row.quantity ?? "0")])),
            ),
          )
  }

  /** Matches the lines of one confirmed, locked order against its receipts. */
  const matchOrder = Effect.fnUntraced(function* (
    { principal, tenantId }: Pick<SupplierBill, "principal" | "tenantId">,
    { purchaseOrderId, lines }: SupplierBill["orders"][number],
    require: Reach["require"],
  ) {
    const matching = yield* purchasing.getMatching({ principal, tenantId, purchaseOrderId })

    yield* require(matching.legalEntityId)

    if (matching.status !== "confirmed") {
      return yield* Effect.fail(
        new PurchaseOrderInvalidState({
          tenantId,
          purchaseOrderId,
          status: matching.status,
        }),
      )
    }

    const lineIds = matching.lines.map((line) => line.purchaseOrderLineId)

    const match = matchBill(
      lines,
      matching.lines,
      yield* billedQuantities(tenantId, "supplier_bill", lineIds),
      yield* creditedPurchaseQuantities(tenantId, lineIds),
    )

    if ("unknownLineId" in match) {
      return yield* Effect.fail(
        new BillLineNotOnOrder({
          tenantId,
          purchaseOrderLineId: match.unknownLineId,
        }),
      )
    }

    return { matching, match }
  })

  /** Locks the orders of a bill and matches them; they are of one supplier account. */
  const matchToReceipts = Effect.fnUntraced(function* (
    bill: SupplierBill,
    require: Reach["require"],
  ) {
    // One order of locking, so two bills on the same orders do not wait for each other.
    for (const id of bill.orders.map(({ purchaseOrderId }) => purchaseOrderId).toSorted()) {
      yield* lockSource(bill.tenantId, ORDER, id)
    }

    const matches = yield* Effect.forEach(bill.orders, (order) => matchOrder(bill, order, require))
    const { matching } = matches[0]!

    const other = matches.find(
      (one) =>
        one.matching.supplierAccountId !== matching.supplierAccountId ||
        one.matching.legalEntityId !== matching.legalEntityId,
    )

    if (other !== undefined) {
      return yield* Effect.fail(
        new BillOrdersOfOneSupplier({
          tenantId: bill.tenantId,
          purchaseOrderId: other.matching.purchaseOrderId,
        }),
      )
    }

    return { matching, matches, match: joinMatches(matches.map((one) => one.match)) }
  })

  const requestBillVariance = Effect.fn("BillingService.requestBillVariance")(function* (
    input: Schema.Codec.Encoded<typeof RequestBillVarianceInput>,
  ) {
    const { decoded, require } = yield* reaching(
      RequestBillVarianceInput,
      BillingCapabilities.supplierBillCreate,
    )(input)

    const { principal, tenantId, billId, reason } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const bill = yield* loadDocument(tenantId, billId, true)
        yield* require(bill.legalEntityId)

        return yield* holds.askAgain({ principal, tenantId }, billId, reason)
      }),
      "billing.supplier_bill_variance.atomic",
    )
  })

  const requirePayable = Effect.fn("BillingService.requirePayable")(function* (
    input: Schema.Codec.Encoded<typeof GetBillingDocumentInput>,
  ) {
    const { principal, tenantId, id } = {
      principal: input.principal,
      ...(yield* getDocument(input)),
    }

    yield* holds.requirePayable({ principal, tenantId }, id)
  })

  const getBillTolerance = Effect.fn("BillingService.getBillTolerance")(function* (
    input: Schema.Codec.Encoded<typeof BillToleranceInput>,
  ) {
    const decoded = yield* readsEntity(BillToleranceInput, BillingCapabilities.documentRead)(input)

    return yield* holds.tolerance(decoded.tenantId, decoded.legalEntityId)
  })

  const configureBillTolerance = Effect.fn("BillingService.configureBillTolerance")(function* (
    input: Schema.Codec.Encoded<typeof ConfigureBillToleranceInput>,
  ) {
    const decoded = yield* readsEntity(
      ConfigureBillToleranceInput,
      BillingCapabilities.billControlConfigure,
    )(input)

    yield* holds.setTolerance(decoded, decoded.legalEntityId, decoded)

    return yield* holds.tolerance(decoded.tenantId, decoded.legalEntityId)
  })

  const getBillLookalikeRules = Effect.fn("BillingService.getBillLookalikeRules")(function* (
    input: Schema.Codec.Encoded<typeof BillToleranceInput>,
  ) {
    const decoded = yield* readsEntity(BillToleranceInput, BillingCapabilities.documentRead)(input)

    return yield* references.rules(decoded.tenantId, decoded.legalEntityId)
  })

  const configureBillLookalikeRules = Effect.fn("BillingService.configureBillLookalikeRules")(
    function* (input: Schema.Codec.Encoded<typeof ConfigureBillLookalikeRulesInput>) {
      const decoded = yield* readsEntity(
        ConfigureBillLookalikeRulesInput,
        BillingCapabilities.billControlConfigure,
      )(input)

      const { principal, tenantId, legalEntityId } = decoded
      yield* references.setRules(tenantId, legalEntityId, principal.userAccountId, decoded)

      return yield* references.rules(tenantId, legalEntityId)
    },
  )

  const listBillExceptions = Effect.fn("BillingService.listBillExceptions")(function* (
    input: Schema.Codec.Encoded<typeof BillExceptionsInput>,
  ) {
    const { tenantId, legalEntityId, partyId } = yield* readsEntity(
      BillExceptionsInput,
      BillingCapabilities.documentRead,
    )(input)

    return yield* exceptions.list(tenantId, legalEntityId, partyId)
  })

  const setBillException = Effect.fn("BillingService.setBillException")(function* (
    input: Schema.Codec.Encoded<typeof SetBillExceptionInput>,
  ) {
    const decoded = yield* readsEntity(
      SetBillExceptionInput,
      BillingCapabilities.billControlConfigure,
    )(input)

    const { tenantId, legalEntityId, partyId, principal, validTo, reason, lookalikes } = decoded

    yield* exceptions.set(decoded, principal.userAccountId, {
      validTo,
      reason,
      overrides: lookalikes,
    })

    return yield* exceptions.list(tenantId, legalEntityId, partyId)
  })

  const endBillException = Effect.fn("BillingService.endBillException")(function* (
    input: Schema.Codec.Encoded<typeof EndBillExceptionInput>,
  ) {
    const decoded = yield* readsEntity(
      EndBillExceptionInput,
      BillingCapabilities.billControlConfigure,
    )(input)

    yield* exceptions.end(decoded, decoded.principal.userAccountId, decoded.reason)

    return yield* exceptions.list(decoded.tenantId, decoded.legalEntityId, decoded.partyId)
  })

  const checkSupplierInvoice = Effect.fn("BillingService.checkSupplierInvoice")(function* (
    input: Schema.Codec.Encoded<typeof CheckSupplierInvoiceInput>,
  ) {
    const { billDate, ...paper } = yield* readsEntity(
      CheckSupplierInvoiceInput,
      BillingCapabilities.supplierBillCreate,
    )(input)

    return yield* references.lookalikes({ ...paper, invoiceDate: billDate })
  })

  const listBillLookalikes = Effect.fn("BillingService.listBillLookalikes")(function* (
    input: Schema.Codec.Encoded<typeof BillLookalikesInput>,
  ) {
    const decoded = yield* readsEntity(BillLookalikesInput, BillingCapabilities.documentRead)(input)

    return yield* references.recorded(decoded.tenantId, decoded.legalEntityId, decoded.billId)
  })

  const postSupplierBill = (bill: SupplierBill, require: Reach["require"]) =>
    database.withTransaction(
      Effect.gen(function* () {
        const { principal, tenantId, supplierReference } = bill
        const scope = { principal, tenantId }

        const posted =
          bill.billId === undefined ? undefined : yield* existing(tenantId, bill.billId)

        if (posted !== undefined) {
          yield* require(posted.legalEntityId)
          yield* requireSameBillDocument(posted, bill, yield* ordersOfBills(tenantId, [posted.id]))

          return posted
        }

        const { matching, matches, match } = yield* matchToReceipts(bill, require)
        const joined = matches.length > 1
        const lines: DraftLine[] = []

        for (const { matching: order, match: ofOrder } of matches) {
          for (const { line, requested, matchedValue } of ofOrder.matched) {
            const product = yield* products.getProduct({ ...scope, productId: line.productId })
            lines.push({
              productId: line.productId,
              description: describedLine(`${product.code} ${product.name}`, line.description),
              quantity: requested.quantity,
              unitPrice: requested.unitPrice,
              taxCodeId: line.taxCodeId,
              sourceLineId: line.purchaseOrderLineId,
              matchedValue: major(matchedValue),
              ...(joined ? { charges: { orderId: order.purchaseOrderId } } : undefined),
            })
          }
        }

        const document = yield* post({
          ...scope,
          invoiceId: bill.billId ?? uuidv7(),
          legalEntityId: matching.legalEntityId,
          kind: "supplier_bill",
          partyId: matching.partyId,
          invoiceDate: bill.billDate,
          dueDate: yield* dueDateOf(bill, matching.partyId),
          sourceType: joined ? SUPPLIER_ACCOUNT : ORDER,
          sourceId: joined ? matching.supplierAccountId : matching.purchaseOrderId,
          creditedInvoiceId: null,
          supplierReference,
          lines,
          journal: supplierBillJournal,
        })

        const similar = yield* references.enter({
          tenantId,
          legalEntityId: document.legalEntityId,
          partyId: document.partyId,
          invoiceId: document.id,
          supplierReference,
          invoiceDate: document.invoiceDate,
          total: document.total,
        })

        yield* holds.place(scope, document, match, similar)

        return document
      }),
      "billing.supplier_bill.atomic",
    )

  const billPurchaseOrder = Effect.fn("BillingService.billPurchaseOrder")(function* (
    input: Schema.Codec.Encoded<typeof BillPurchaseOrderInput>,
  ) {
    const { decoded, require } = yield* reaching(
      BillPurchaseOrderInput,
      BillingCapabilities.supplierBillCreate,
    )(input)

    const { purchaseOrderId, lines, ...bill } = decoded

    return yield* postSupplierBill({ ...bill, orders: [{ purchaseOrderId, lines }] }, require).pipe(
      Effect.catchTag("BillOrdersOfOneSupplier", Effect.die),
    )
  })

  const billPurchaseOrders = Effect.fn("BillingService.billPurchaseOrders")(function* (
    input: Schema.Codec.Encoded<typeof BillPurchaseOrdersInput>,
  ) {
    const { decoded, require } = yield* reaching(
      BillPurchaseOrdersInput,
      BillingCapabilities.supplierBillCreate,
    )(input)

    return yield* postSupplierBill(decoded, require)
  })

  /** The credit settles the invoice first; any remainder stays open as a credit balance. */
  const applyNewCredit = (invoice: BillingDocument, creditNote: BillingDocument) =>
    Effect.gen(function* () {
      const applied =
        minor(invoice.openAmount) < minor(creditNote.total)
          ? minor(invoice.openAmount)
          : minor(creditNote.total)

      if (applied === 0n) return creditNote
      // Settlement cannot fail here, so a failure is a defect, not a typed error: both documents are
      // locked in this transaction, the credit note is new (a replay returned earlier), and the
      // applied amount is the smaller of the invoice's open amount and the credit note's total (its
      // open amount), so it exceeds neither and no settlement of these sources exists yet.
      const impossible = (error: Parameters<typeof Effect.die>[0]) => Effect.die(error)

      const guarded = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.catch(impossible))

      yield* guarded(
        settle(
          invoice.tenantId,
          invoice.id,
          applied,
          { type: `billing.${creditNote.kind}`, id: creditNote.id },
          creditNote.invoiceDate,
        ),
      )

      return yield* guarded(
        settle(
          invoice.tenantId,
          creditNote.id,
          applied,
          { type: `billing.${invoice.kind}`, id: invoice.id },
          creditNote.invoiceDate,
        ),
      )
    })

  /** Credits lines of a locked document, and applies the credit to what is still open of it. */
  const issueCredit = Effect.fnUntraced(function* (
    asked: Pick<
      Schema.Schema.Type<typeof CreditInvoiceInput>,
      "principal" | "tenantId" | "creditNoteId" | "creditDate" | "lines"
    >,
    invoice: BillingDocument,
    /** What the credit is for, when it is not a correction of the document itself. */
    source: { readonly type: string | null; readonly id: string | null } = {
      type: invoice.sourceType,
      id: invoice.sourceId,
    },
  ) {
    yield* issuedHere(invoice)

    const { principal, tenantId, creditDate } = asked
    const receivable = invoice.kind === "customer_invoice"
    const creditKind: InvoiceKind = receivable ? "customer_credit_note" : "supplier_credit_note"
    const lineIds = invoice.lines.map((line) => line.id)
    const credited = yield* billedQuantities(tenantId, creditKind, lineIds)
    const creditedMatched = yield* billedMatchedValues(tenantId, creditKind, lineIds)
    const built = creditLinesFor(invoice, asked.lines, credited, creditedMatched)

    if (!("lines" in built)) {
      return yield* Effect.fail(
        new CreditExceedsInvoice({
          tenantId,
          invoiceLineId: built.invoiceLineId,
          available: built.available.toString(),
        }),
      )
    }

    const creditNote = yield* post({
      principal,
      tenantId,
      invoiceId: asked.creditNoteId ?? uuidv7(),
      legalEntityId: invoice.legalEntityId,
      kind: creditKind,
      partyId: invoice.partyId,
      invoiceDate: creditDate,
      taxDate: invoice.invoiceDate,
      sourceType: source.type,
      sourceId: source.id,
      creditedInvoiceId: invoice.id,
      supplierReference: null,
      lines: built.lines,
      journal: creditJournal(receivable),
    })

    const creditedInFull = invoice.lines.every(({ id, quantity }) => {
      const now = asked.lines.find(({ invoiceLineId }) => invoiceLineId === id)?.quantity ?? "0"

      return (credited.get(id) ?? 0n) + BigInt(now) === BigInt(quantity)
    })

    if (invoice.kind === "supplier_bill") {
      if (creditedInFull) yield* references.free(tenantId, invoice.id)

      const { own, orders } = yield* holds.ordersOfCredited(tenantId, invoice.id)

      for (const orderId of own) {
        yield* missingGoods.review({ principal, tenantId }, orderId, "credit", creditDate)
      }

      yield* holds.review({ principal, tenantId }, orders, "credit")
    }

    return yield* applyNewCredit(invoice, creditNote)
  })

  const creditInvoice = Effect.fn("BillingService.creditInvoice")(function* (
    input: Schema.Codec.Encoded<typeof CreditInvoiceInput>,
  ) {
    const { decoded, require } = yield* reaching(
      CreditInvoiceInput,
      BillingCapabilities.creditNoteCreate,
    )(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const posted =
          decoded.creditNoteId === undefined
            ? undefined
            : yield* existing(decoded.tenantId, decoded.creditNoteId)

        if (posted !== undefined) {
          yield* require(posted.legalEntityId)
          yield* requireSameDocument(
            posted,
            posted.creditedInvoiceId === decoded.invoiceId &&
              posted.invoiceDate === decoded.creditDate,
          )

          return posted
        }

        const invoice = yield* loadDocument(decoded.tenantId, decoded.invoiceId, true)
        yield* require(invoice.legalEntityId)

        if (isCreditNote(invoice.kind)) {
          return yield* Effect.fail(
            new BillingDocumentNotFound({
              tenantId: decoded.tenantId,
              invoiceId: decoded.invoiceId,
            }),
          )
        }

        return yield* issueCredit(decoded, invoice)
      }),
      "billing.credit_note.atomic",
    )
  })

  const creditReturn = Effect.fn("BillingService.creditReturn")(function* (
    input: Schema.Codec.Encoded<typeof CreditReturnInput>,
  ) {
    const { decoded, require } = yield* reaching(
      CreditReturnInput,
      BillingCapabilities.creditNoteCreate,
    )(input)

    const { principal, tenantId, returnId, creditDate } = decoded
    const scope = { principal, tenantId }

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { orderId, legalEntityId } = yield* sales.getReturn({ ...scope, returnId })
        yield* require(legalEntityId)
        // The same lock as an invoice of the order takes, so what is invoiced stands still.
        yield* lockSource(tenantId, "sales.order", orderId)

        const returned = yield* sales.getReturn({ ...scope, returnId })
        const order = yield* sales.getFulfillment({ ...scope, orderId })
        const lineIds = order.lines.map((line) => line.orderLineId)

        const due = returnCreditDue({
          lines: returned.lines,
          chargeable: new Map(
            order.lines.map((line) => [line.orderLineId, BigInt(line.chargeable)]),
          ),
          invoiced: yield* billedQuantities(tenantId, "customer_invoice", lineIds),
          credited: yield* returnCredits.quantities(tenantId, lineIds),
          creditedHere: yield* returnCredits.quantities(tenantId, lineIds, returnId),
        })

        const open = yield* returnCredits.openLines(tenantId, [...due.keys()])

        for (const [invoiceId, lines] of splitOverInvoices(due, open)) {
          const invoice = yield* loadDocument(tenantId, invoiceId, true)
          yield* issueCredit({ ...scope, creditDate, lines }, invoice, {
            type: RETURN_SOURCE,
            id: returnId,
          })
        }

        const notes = yield* Effect.forEach(yield* returnCredits.notes(tenantId, returnId), (id) =>
          loadDocument(tenantId, id),
        )

        return notes.length === 0
          ? yield* Effect.fail(new NothingToCredit({ tenantId, returnId }))
          : notes
      }),
      "billing.return_credit.atomic",
    )
  })

  const applySettlement = Effect.fn("BillingService.applySettlement")(function* (
    input: Schema.Codec.Encoded<typeof ApplySettlementInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ApplySettlementInput,
      BillingCapabilities.settlementApply,
    )(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const document = yield* loadDocument(decoded.tenantId, decoded.invoiceId, true)
        yield* require(document.legalEntityId)

        if (document.kind === "supplier_bill") {
          yield* holds.pay(decoded, document.id)
        }

        return yield* settle(
          decoded.tenantId,
          decoded.invoiceId,
          minor(decoded.amount),
          decoded.source,
          decoded.settledOn,
        )
      }),
      "billing.settlement.atomic",
    )
  })

  const releaseSettlement = Effect.fn("BillingService.releaseSettlement")(function* (
    input: Schema.Codec.Encoded<typeof ReleaseSettlementInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ReleaseSettlementInput,
      BillingCapabilities.settlementApply,
    )(input)

    const { tenantId, invoiceId, source, releasedOn } = decoded
    const releaseType = `${source.type}.release`

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const document = yield* loadDocument(tenantId, invoiceId, true)
        yield* require(document.legalEntityId)

        const rows = yield* database.query(
          (db) =>
            db
              .select()
              .from(invoiceSettlements)
              .where(
                and(
                  eq(invoiceSettlements.tenantId, tenantId),
                  eq(invoiceSettlements.invoiceId, invoiceId),
                  inArray(invoiceSettlements.sourceType, [source.type, releaseType]),
                  eq(invoiceSettlements.sourceId, source.id),
                ),
              ),
          "billing.settlement.lookup",
        )

        if (rows.some(({ sourceType }) => sourceType === releaseType)) return document

        const [settled] = rows

        if (settled === undefined || settled.settledOn > releasedOn)
          return yield* Effect.fail(
            new SettlementConflict({ tenantId, invoiceId, sourceId: source.id }),
          )

        const openAmount = major(minor(document.openAmount) + minor(settled.amount))
        yield* database.transaction(async (tx) => {
          await tx.insert(invoiceSettlements).values({
            tenantId,
            invoiceId,
            sourceType: releaseType,
            sourceId: source.id,
            amount: `-${settled.amount}`,
            settledOn: releasedOn,
          })
          await tx
            .update(invoices)
            .set({ openAmount })
            .where(and(eq(invoices.tenantId, tenantId), eq(invoices.id, invoiceId)))
        }, "billing.settlement.release")

        return { ...document, openAmount }
      }),
      "billing.settlement_release.atomic",
    )
  })

  const applyCredit = Effect.fn("BillingService.applyCredit")(function* (
    input: Schema.Codec.Encoded<typeof ApplyCreditInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ApplyCreditInput,
      BillingCapabilities.settlementApply,
    )(input)

    const { tenantId, creditNoteId, invoiceId, appliedOn } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // Both are locked in one order, so two applications of the same documents cannot deadlock.
        const held = yield* Effect.forEach([creditNoteId, invoiceId].toSorted(), (id) =>
          loadDocument(tenantId, id, true),
        )

        const creditNote = held.find((document) => document.id === creditNoteId)!
        const invoice = held.find((document) => document.id === invoiceId)!
        yield* require(creditNote.legalEntityId)

        const applicable =
          creditNote.kind ===
            (invoice.kind === "customer_invoice"
              ? "customer_credit_note"
              : "supplier_credit_note") &&
          !isCreditNote(invoice.kind) &&
          creditNote.partyId === invoice.partyId &&
          creditNote.legalEntityId === invoice.legalEntityId &&
          appliedOn >= creditNote.invoiceDate &&
          appliedOn >= invoice.invoiceDate

        if (!applicable) {
          return yield* Effect.fail(new CreditNotApplicable({ tenantId, creditNoteId, invoiceId }))
        }

        const amount = minor(decoded.amount)

        yield* settle(
          tenantId,
          invoiceId,
          amount,
          { type: `billing.${creditNote.kind}`, id: creditNoteId },
          appliedOn,
        )

        return yield* settle(
          tenantId,
          creditNoteId,
          amount,
          { type: `billing.${invoice.kind}`, id: invoiceId },
          appliedOn,
        )
      }),
      "billing.credit_application.atomic",
    )
  })

  const getDocument = Effect.fn("BillingService.getDocument")(function* (
    input: Schema.Codec.Encoded<typeof GetBillingDocumentInput>,
  ) {
    const { decoded, require } = yield* reaching(
      GetBillingDocumentInput,
      BillingCapabilities.documentRead,
    )(input)

    const document = yield* loadDocument(decoded.tenantId, decoded.invoiceId)
    yield* require(document.legalEntityId)

    return document
  })

  /** The layout an issued document prints with: the chosen one for this print, else its own. */
  const layoutToPrint = Effect.fnUntraced(function* (
    input: Schema.Schema.Type<typeof PrintBillingDocumentInput>,
    document: Schema.Schema.Type<typeof BillingDocument>,
    issued: { readonly printLayoutVersionId: string | null; readonly issuedAt: Date },
  ) {
    const { principal, tenantId, layoutId } = input

    if (layoutId !== undefined) {
      // Only a customer invoice has layouts to choose from.
      return document.kind === "customer_invoice"
        ? yield* invoiceLayout.chosenVersion({
            tenantId,
            legalEntityId: document.legalEntityId,
            layoutId,
            issuedAt: issued.issuedAt.toISOString(),
          })
        : yield* Effect.fail(new PrintLayoutNotFound({ tenantId, layoutId }))
    }

    return issued.printLayoutVersionId === null
      ? null
      : yield* invoiceLayout
          .layoutVersion({ principal, tenantId, versionId: issued.printLayoutVersionId })
          .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))
  })

  /** The issued facts in the form the layout names; an invoice from before snapshots has none. */
  const printedForm = Effect.fnUntraced(function* (
    layout: PrintedDocument["layout"],
    snapshot: typeof InvoiceDocumentSnapshot.Type | null,
    issuedAt: Date | undefined,
  ) {
    const versionId = layout?.settings.formVersionId

    if (versionId == null || snapshot === null || issuedAt === undefined) return null

    return yield* forms.printedWith(versionId, snapshot, issuedAt)
  })

  const getPrintedDocument = Effect.fn("BillingService.getPrintedDocument")(function* (
    input: Schema.Codec.Encoded<typeof PrintBillingDocumentInput>,
  ) {
    const { decoded, require } = yield* reaching(
      PrintBillingDocumentInput,
      BillingCapabilities.documentRead,
    )(input)

    const document = yield* loadDocument(decoded.tenantId, decoded.invoiceId)
    yield* require(document.legalEntityId)
    yield* issuedHere(document)

    const [row] = yield* database.query(
      (db) =>
        db
          .select({
            snapshot: invoices.issuedSnapshot,
            printLayoutVersionId: invoices.printLayoutVersionId,
            issuedAt: invoices.createdAt,
          })
          .from(invoices)
          .where(and(eq(invoices.tenantId, decoded.tenantId), eq(invoices.id, decoded.invoiceId))),
      "billing.document.print_facts",
    )

    const layout = row === undefined ? null : yield* layoutToPrint(decoded, document, row)

    const snapshot =
      row?.snapshot == null
        ? null
        : yield* Schema.decodeUnknownEffect(InvoiceDocumentSnapshot)(row.snapshot).pipe(
            Effect.mapError(
              (cause) =>
                new DatabaseFailure({ operation: "billing.issued_snapshot.decode", cause }),
            ),
          )

    const terms = snapshot?.payload.originalTerms

    return {
      document,
      layout,
      form: yield* printedForm(layout, snapshot, row?.issuedAt),
      issuance:
        snapshot === null || terms === undefined
          ? null
          : {
              dueDate: terms.dueDate,
              paymentTerms: terms.name,
              billingAddress: snapshot.payload.billingAddress ?? null,
            },
    } satisfies PrintedDocument
  })

  const listDocuments = Effect.fn("BillingService.listDocuments")(function* (
    input: Schema.Codec.Encoded<typeof ListBillingDocumentsInput>,
  ) {
    const decoded = yield* readsEntity(
      ListBillingDocumentsInput,
      BillingCapabilities.documentRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({ id: invoices.id })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, decoded.tenantId),
              eq(invoices.legalEntityId, decoded.legalEntityId),
              decoded.partyId === undefined ? undefined : eq(invoices.partyId, decoded.partyId),
              decoded.side === undefined
                ? undefined
                : inArray(invoices.kind, kindsOf(decoded.side)),
              decoded.from === undefined ? undefined : gte(ledgerDate, decoded.from),
              decoded.to === undefined ? undefined : lte(ledgerDate, decoded.to),
              decoded.sourceId === undefined
                ? undefined
                : or(
                    eq(invoices.sourceId, decoded.sourceId),
                    inArray(
                      invoices.id,
                      db
                        .select({ id: invoiceLines.invoiceId })
                        .from(invoiceLines)
                        .where(
                          and(
                            eq(invoiceLines.tenantId, decoded.tenantId),
                            eq(invoiceLines.orderId, decoded.sourceId),
                          ),
                        ),
                    ),
                  ),
              decoded.creditedInvoiceId === undefined
                ? undefined
                : eq(invoices.creditedInvoiceId, decoded.creditedInvoiceId),
            ),
          )
          .orderBy(asc(invoices.invoiceDate), asc(invoices.number))
          .limit(500),
      "billing.document.list",
    )

    return yield* Effect.forEach(rows, (row) => loadDocument(decoded.tenantId, row.id)).pipe(
      Effect.catchTag("BillingDocumentNotFound", (error) => Effect.die(error)),
    )
  })

  const findByNumber = Effect.fn("BillingService.findByNumber")(function* (
    input: Schema.Codec.Encoded<typeof NumberLookupInput>,
  ) {
    const { decoded, within } = yield* reaching(
      NumberLookupInput,
      BillingCapabilities.documentRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            id: invoices.id,
            kind: invoices.kind,
            number: invoices.number,
            legalEntityId: invoices.legalEntityId,
          })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, decoded.tenantId),
              eq(invoices.number, decoded.number),
              within(invoices.legalEntityId),
            ),
          )
          .limit(20),
      "billing.number.lookup",
    )

    return rows.map((row) => ({
      type: `billing.${row.kind}` as const,
      id: row.id,
      number: row.number,
      legalEntityId: row.legalEntityId,
    }))
  })

  const findReferences = Effect.fn("BillingService.findReferences")(function* (
    input: Schema.Codec.Encoded<typeof FindReferencesInput>,
  ) {
    const { decoded, within } = yield* reaching(
      FindReferencesInput,
      BillingCapabilities.documentRead,
    )(input)

    if (decoded.ids.length === 0) return []

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            id: invoices.id,
            kind: invoices.kind,
            number: invoices.number,
            legalEntityId: invoices.legalEntityId,
            partyId: invoices.partyId,
            total: invoices.total,
            openAmount: invoices.openAmount,
            date: invoices.invoiceDate,
          })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, decoded.tenantId),
              inArray(invoices.id, [...decoded.ids]),
              within(invoices.legalEntityId),
            ),
          ),
      "billing.document.references",
    )

    return rows.map(({ kind, ...row }): DocumentFacts => ({ ...row, type: `billing.${kind}` }))
  })

  const netSales = Effect.fn("BillingService.netSales")(function* (
    input: Schema.Codec.Encoded<typeof NetSalesInput>,
  ) {
    const decoded = yield* readsEntity(NetSalesInput, BillingCapabilities.documentRead)(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({ kind: invoices.kind, subtotal: sum(invoices.subtotal) })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, decoded.tenantId),
              eq(invoices.legalEntityId, decoded.legalEntityId),
              inArray(invoices.kind, kindsOf("receivable")),
              isNull(invoices.openedOn),
              gte(invoices.invoiceDate, decoded.from),
              lte(invoices.invoiceDate, decoded.to),
            ),
          )
          .groupBy(invoices.kind),
      "billing.net_sales",
    )

    const net = rows.reduce(
      (total, row) =>
        total +
        (isCreditNote(row.kind) ? -1n : 1n) * (row.subtotal === null ? 0n : minor(row.subtotal)),
      0n,
    )

    return {
      legalEntityId: decoded.legalEntityId,
      from: decoded.from,
      to: decoded.to,
      netSales: major(net),
    }
  })

  const largestInvoices = Effect.fn("BillingService.largestInvoices")(function* (
    input: Schema.Codec.Encoded<typeof LargestInvoicesInput>,
  ) {
    const decoded = yield* readsEntity(
      LargestInvoicesInput,
      BillingCapabilities.documentRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            invoiceId: invoices.id,
            number: invoices.number,
            partyId: invoices.partyId,
            invoiceDate: invoices.invoiceDate,
            subtotal: invoices.subtotal,
          })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, decoded.tenantId),
              eq(invoices.legalEntityId, decoded.legalEntityId),
              eq(invoices.kind, "customer_invoice"),
              isNull(invoices.openedOn),
              gte(invoices.invoiceDate, decoded.from),
              lte(invoices.invoiceDate, decoded.to),
            ),
          )
          .orderBy(desc(invoices.subtotal), asc(invoices.number))
          .limit(decoded.limit),
      "billing.largest_invoices",
    )

    return rows.map((row) => ({ ...row, subtotal: normalize(row.subtotal) }))
  })

  const counterpartyTrade = Effect.fn("BillingService.counterpartyTrade")(function* (
    input: Schema.Codec.Encoded<typeof CounterpartyTradeInput>,
  ) {
    const decoded = yield* readsEntity(
      CounterpartyTradeInput,
      BillingCapabilities.documentRead,
    )(input)

    if (decoded.partyIds.length === 0) return []

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            partyId: invoices.partyId,
            kind: invoices.kind,
            subtotal: sum(invoices.subtotal),
          })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, decoded.tenantId),
              eq(invoices.legalEntityId, decoded.legalEntityId),
              inArray(invoices.partyId, [...new Set(decoded.partyIds)]),
              isNull(invoices.openedOn),
              gte(invoices.invoiceDate, decoded.from),
              lte(invoices.invoiceDate, decoded.to),
            ),
          )
          .groupBy(invoices.partyId, invoices.kind)
          .orderBy(asc(invoices.partyId)),
      "billing.counterparty_trade",
    )

    const trade = new Map<string, { receivable: bigint; payable: bigint }>()

    for (const row of rows) {
      const amounts = trade.get(row.partyId) ?? { receivable: 0n, payable: 0n }
      const subtotal = row.subtotal === null ? 0n : minor(row.subtotal)
      amounts[sideOf(row.kind)] += isCreditNote(row.kind) ? -subtotal : subtotal
      trade.set(row.partyId, amounts)
    }

    return [...trade].map(([partyId, amounts]) => ({
      partyId,
      netSales: major(amounts.receivable),
      netPurchases: major(amounts.payable),
    }))
  })

  const listHeldBills = Effect.fn("BillingService.listHeldBills")(function* (
    input: Schema.Codec.Encoded<typeof HeldBillsInput>,
  ) {
    const decoded = yield* readsEntity(HeldBillsInput, BillingCapabilities.documentRead)(input)

    return yield* holds.list(decoded, decoded.legalEntityId)
  })

  const listMissingGoods = Effect.fn("BillingService.listMissingGoods")(function* (
    input: Schema.Codec.Encoded<typeof MissingGoodsInput>,
  ) {
    const decoded = yield* readsEntity(MissingGoodsInput, BillingCapabilities.documentRead)(input)

    return yield* missingGoods.list(decoded.tenantId, decoded.legalEntityId, readUndelivered)
  })

  const listMissingGoodsClearings = Effect.fn("BillingService.listMissingGoodsClearings")(
    function* (input: Schema.Codec.Encoded<typeof MissingGoodsInput>) {
      const decoded = yield* readsEntity(MissingGoodsInput, BillingCapabilities.documentRead)(input)

      return yield* missingGoods.clearings(decoded, decoded.legalEntityId)
    },
  )

  const getMissingGoodsClearing = Effect.fn("BillingService.getMissingGoodsClearing")(function* (
    input: Schema.Codec.Encoded<typeof MissingGoodsClearingInput>,
  ) {
    const { decoded, require } = yield* reaching(
      MissingGoodsClearingInput,
      BillingCapabilities.documentRead,
    )(input)

    const lines = yield* missingGoods.load(decoded.tenantId, decoded.clearingId)
    yield* require(lines[0].clearing.legalEntityId)

    return yield* missingGoods.viewOf(decoded, lines)
  })

  const requestMissingGoods = Effect.fn("BillingService.requestMissingGoods")(function* (
    input: Schema.Codec.Encoded<typeof RequestMissingGoodsInput>,
  ) {
    const { decoded, require } = yield* reaching(
      RequestMissingGoodsInput,
      BillingCapabilities.missingGoodsClear,
    )(input)

    return yield* database.withTransaction(
      missingGoods.request(decoded, decoded, readUndelivered, require),
      "billing.missing_goods_request.atomic",
    )
  })

  const clearMissingGoods = Effect.fn("BillingService.clearMissingGoods")(function* (
    input: Schema.Codec.Encoded<typeof ClearMissingGoodsInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ClearMissingGoodsInput,
      BillingCapabilities.missingGoodsClear,
    )(input)

    const { tenantId, clearingId, postingDate } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [{ clearing }] = yield* missingGoods.load(tenantId, clearingId)
        yield* require(clearing.legalEntityId)

        return yield* missingGoods.clear(decoded, clearingId, postingDate)
      }),
      "billing.missing_goods_clearing.atomic",
    )
  })

  const takeBackMissingGoods = Effect.fn("BillingService.takeBackMissingGoods")(function* (
    input: Schema.Codec.Encoded<typeof TakeBackMissingGoodsInput>,
  ) {
    const { decoded, require } = yield* reaching(
      TakeBackMissingGoodsInput,
      BillingCapabilities.missingGoodsClear,
    )(input)

    const { tenantId, clearingId } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [{ clearing }] = yield* missingGoods.load(tenantId, clearingId)
        yield* require(clearing.legalEntityId)

        return yield* missingGoods.takeBack(decoded, clearingId, decoded)
      }),
      "billing.missing_goods_undoing.atomic",
    )
  })

  const getPipelineFacts = Effect.fn("BillingService.getPipelineFacts")(function* (
    input: Schema.Codec.Encoded<typeof PipelineFactsInput>,
  ) {
    const decoded = yield* readsEntity(PipelineFactsInput, BillingCapabilities.documentRead)(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            kind: invoices.kind,
            open: sql<boolean>`${invoices.openAmount} > 0`.mapWith(Boolean),
            count: count(),
            oldest: min(invoices.invoiceDate),
            openAmount: sum(invoices.openAmount),
            total: sum(invoices.total),
          })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, decoded.tenantId),
              eq(invoices.legalEntityId, decoded.legalEntityId),
              inArray(invoices.kind, ["customer_invoice", "supplier_bill"]),
            ),
          )
          .groupBy(invoices.kind, sql`${invoices.openAmount} > 0`),
      "billing.pipeline.facts",
    )

    const stage = (kind: InvoiceKind, open: boolean) => {
      const row = rows.find((candidate) => candidate.kind === kind && candidate.open === open)

      return {
        count: row?.count ?? 0,
        oldestDate: row?.oldest ?? null,
        value: normalize((open ? row?.openAmount : row?.total) ?? "0"),
      }
    }

    return {
      customerInvoiced: stage("customer_invoice", true),
      customerPaid: stage("customer_invoice", false),
      supplierBilled: stage("supplier_bill", true),
      supplierPaid: stage("supplier_bill", false),
    }
  })

  const listStage = Effect.fn("BillingService.listStage")(function* (
    input: Schema.Codec.Encoded<typeof BillingStageInput>,
  ) {
    const decoded = yield* readsEntity(BillingStageInput, BillingCapabilities.documentRead)(input)
    const { open } = decoded

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            id: invoices.id,
            date: invoices.invoiceDate,
            value: open ? invoices.openAmount : invoices.total,
          })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, decoded.tenantId),
              eq(invoices.legalEntityId, decoded.legalEntityId),
              eq(invoices.kind, decoded.kind),
              open ? sql`${invoices.openAmount} > 0` : sql`${invoices.openAmount} <= 0`,
            ),
          )
          .orderBy(open ? asc(invoices.invoiceDate) : desc(invoices.invoiceDate), asc(invoices.id))
          .limit(decoded.limit),
      "billing.pipeline.stage",
    )

    return rows.map((row) => ({ ...row, value: normalize(row.value) }))
  })

  /** The legal entities that billed any of these order lines. */
  const billingEntitiesOf = (tenantId: string, lineIds: ReadonlyArray<string>) =>
    lineIds.length === 0
      ? Effect.succeed([])
      : database
          .query(
            (db) =>
              db
                .selectDistinct({ legalEntityId: invoices.legalEntityId })
                .from(invoiceLines)
                .innerJoin(
                  invoices,
                  and(
                    eq(invoices.tenantId, invoiceLines.tenantId),
                    eq(invoices.id, invoiceLines.invoiceId),
                  ),
                )
                .where(
                  and(
                    eq(invoiceLines.tenantId, tenantId),
                    inArray(invoiceLines.sourceLineId, [...lineIds]),
                  ),
                ),
            "billing.billed_lines.legal_entities",
          )
          .pipe(Effect.map((rows) => rows.map((row) => row.legalEntityId)))

  const billedQuantitiesOf = Effect.fn("BillingService.billedQuantities")(function* (
    input: Schema.Codec.Encoded<typeof BilledQuantitiesInput>,
  ) {
    const { decoded, wholeTenant, require } = yield* reaching(
      BilledQuantitiesInput,
      BillingCapabilities.documentRead,
    )(input)

    const lineIds = [...decoded.sourceLineIds]

    // A line left out would read as not billed, so another entity's line refuses the whole read.
    if (!wholeTenant) {
      yield* Effect.forEach(yield* billingEntitiesOf(decoded.tenantId, lineIds), require)
    }

    if (decoded.side === "receivable") {
      const invoiced = yield* netInvoiced(decoded.tenantId, lineIds)

      return [...invoiced].map(([sourceLineId, quantity]) => ({
        sourceLineId,
        quantity: quantity.toString(),
      }))
    }

    const billed = yield* billedQuantities(decoded.tenantId, "supplier_bill", lineIds)
    const credited = yield* creditedPurchaseQuantities(decoded.tenantId, lineIds)

    return [...billed].map(([sourceLineId, quantity]) => ({
      sourceLineId,
      quantity: (quantity - (credited.get(sourceLineId) ?? 0n)).toString(),
    }))
  })

  const listOpenItems = Effect.fn("BillingService.listOpenItems")(function* (
    input: Schema.Codec.Encoded<typeof ListOpenItemsInput>,
  ) {
    const decoded = yield* readsEntity(ListOpenItemsInput, BillingCapabilities.documentRead)(input)

    // The open amount on the as-of date: the total less what was settled by then.
    const openAsOf = sql<string>`${invoices.total} - coalesce((
      select sum(${invoiceSettlements.amount}) from ${invoiceSettlements}
      where ${invoiceSettlements.tenantId} = ${invoices.tenantId}
        and ${invoiceSettlements.invoiceId} = ${invoices.id}
        and ${invoiceSettlements.settledOn} <= ${decoded.asOf}
    ), 0)`

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            invoiceId: invoices.id,
            kind: invoices.kind,
            number: invoices.number,
            partyId: invoices.partyId,
            invoiceDate: invoices.invoiceDate,
            dueDate: invoices.dueDate,
            total: invoices.total,
            openAmount: openAsOf,
          })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, decoded.tenantId),
              eq(invoices.legalEntityId, decoded.legalEntityId),
              inArray(invoices.kind, kindsOf(decoded.side)),
              sql`${openAsOf} <> 0`,
              lte(ledgerDate, decoded.asOf),
              decoded.partyId === undefined ? undefined : eq(invoices.partyId, decoded.partyId),
            ),
          )
          .orderBy(asc(invoices.invoiceDate), asc(invoices.number)),
      "billing.open_items",
    )

    return rows.map(({ dueDate, ...row }) => {
      const item = {
        ...row,
        total: normalize(row.total),
        openAmount: major(isCreditNote(row.kind) ? -minor(row.openAmount) : minor(row.openAmount)),
      }

      return dueDate === null ? item : { ...item, dueDate }
    })
  })

  /** Everything about a retained document except its bytes. */
  const importedArtifactColumns = {
    id: importedArtifacts.id,
    tenantId: importedArtifacts.tenantId,
    invoiceId: importedArtifacts.invoiceId,
    sourceSystem: importedArtifacts.sourceSystem,
    sourceReference: importedArtifacts.sourceReference,
    filename: importedArtifacts.filename,
    mediaType: importedArtifacts.mediaType,
    contentHash: importedArtifacts.contentHash,
    byteSize: importedArtifacts.byteSize,
    importedBy: importedArtifacts.importedBy,
  }

  const importArtifact = Effect.fn("BillingService.importArtifact")(function* (
    input: Schema.Codec.Encoded<typeof ImportArtifactInput>,
  ) {
    const { decoded, wholeTenant, require } = yield* reaching(
      ImportArtifactInput,
      BillingCapabilities.importedArtifactImport,
    )(input)

    // A file without an invoice has no legal entity, so it needs a tenant-wide grant.
    if (!wholeTenant) {
      const invoice =
        decoded.invoiceId === undefined
          ? undefined
          : yield* existing(decoded.tenantId, decoded.invoiceId)

      yield* require(invoice?.legalEntityId ?? null)
    }

    // The hash is the server's own: the caller supplies bytes, never a digest to trust.
    const contentHash = yield* sha256Hex(decoded.content).pipe(
      Effect.catchTag("DocumentHashFailure", Effect.die),
    )

    const { tenantId, sourceSystem, sourceReference } = decoded
    const invoiceId = decoded.invoiceId ?? null

    return yield* database
      .transaction(async (tx) => {
        const [created] = await tx
          .insert(importedArtifacts)
          .values({
            tenantId,
            invoiceId,
            sourceSystem,
            sourceReference,
            filename: decoded.filename,
            mediaType: decoded.mediaType,
            contentHash,
            byteSize: decoded.content.byteLength,
            content: Buffer.from(decoded.content),
            importedBy: decoded.principal.userAccountId,
          })
          .onConflictDoNothing({
            target: [
              importedArtifacts.tenantId,
              importedArtifacts.sourceSystem,
              importedArtifacts.sourceReference,
            ],
          })
          .returning(importedArtifactColumns)

        if (created !== undefined) return { duplicate: false, artifact: created }

        const [existing] = await tx
          .select(importedArtifactColumns)
          .from(importedArtifacts)
          .where(
            and(
              eq(importedArtifacts.tenantId, tenantId),
              eq(importedArtifacts.sourceSystem, sourceSystem),
              eq(importedArtifacts.sourceReference, sourceReference),
            ),
          )

        return { duplicate: true, artifact: existing! }
      }, "billing.imported_artifact.import")
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "imported_artifacts_invoice_fkey", "23503") &&
          invoiceId !== null
            ? new BillingDocumentNotFound({ tenantId, invoiceId })
            : error,
        ),
        Effect.flatMap((result) =>
          result.duplicate &&
          (result.artifact.contentHash !== contentHash ||
            result.artifact.invoiceId !== invoiceId ||
            result.artifact.filename !== decoded.filename ||
            result.artifact.mediaType !== decoded.mediaType)
            ? Effect.fail(new ImportedArtifactConflict({ tenantId, sourceSystem, sourceReference }))
            : Effect.succeed(result),
        ),
      )
  })

  const getImportedArtifact = Effect.fn("BillingService.getImportedArtifact")(function* (
    input: Schema.Codec.Encoded<typeof GetImportedArtifactInput>,
  ) {
    const { decoded, require } = yield* reaching(
      GetImportedArtifactInput,
      BillingCapabilities.documentRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            artifact: { ...importedArtifactColumns, content: importedArtifacts.content },
            legalEntityId: invoices.legalEntityId,
          })
          .from(importedArtifacts)
          .leftJoin(
            invoices,
            and(
              eq(invoices.tenantId, importedArtifacts.tenantId),
              eq(invoices.id, importedArtifacts.invoiceId),
            ),
          )
          .where(
            and(
              eq(importedArtifacts.tenantId, decoded.tenantId),
              eq(importedArtifacts.id, decoded.artifactId),
            ),
          ),
      "billing.imported_artifact.get",
    )

    const row = rows[0]

    if (row === undefined) {
      return yield* new ImportedArtifactNotFound({
        tenantId: decoded.tenantId,
        artifactId: decoded.artifactId,
      })
    }

    yield* require(row.legalEntityId)

    // The driver returns a Buffer; callers get plain bytes.
    return { ...row.artifact, content: new Uint8Array(row.artifact.content) }
  })

  return {
    invoiceSalesOrder,
    proposeCombinedInvoices,
    postCombinedInvoice,
    requestBillVariance,
    requirePayable,
    getBillTolerance,
    configureBillTolerance,
    getBillLookalikeRules,
    configureBillLookalikeRules,
    checkSupplierInvoice,
    listBillLookalikes,
    billPurchaseOrder,
    billPurchaseOrders,
    creditInvoice,
    creditReturn,
    applyCredit,
    applySettlement,
    releaseSettlement,
    getDocument,
    getPrintedDocument,
    listDocuments,
    listOpenItems,
    getPipelineFacts,
    listStage,
    listHeldBills,
    listBillExceptions,
    setBillException,
    endBillException,
    listMissingGoods,
    listMissingGoodsClearings,
    getMissingGoodsClearing,
    requestMissingGoods,
    clearMissingGoods,
    takeBackMissingGoods,
    netSales,
    largestInvoices,
    counterpartyTrade,
    findByNumber,
    findReferences,
    billedQuantities: billedQuantitiesOf,
    importArtifact,
    getImportedArtifact,
  } satisfies BillingService
})

export const BillingLive = Layer.effect(BillingService, makeBillingService)
