import { and, asc, between, eq, inArray } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  Database,
  isDatabaseConstraint,
  sha256Hex,
  uuidv7,
} from "../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
  reachingCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { taxInvoiceBatches, taxInvoices } from "../db/schema.ts"
import { LocalizationIdCapabilities } from "./capabilities.ts"
import { builtInUnitCodes } from "./coretax-units.ts"
import { type CoretaxInvoice, coretaxXml } from "./coretax-xml.ts"
import {
  ExportTaxInvoicesInput,
  GetTaxInvoiceBatchInput,
  ListTaxInvoicesInput,
  ProposeTaxInvoicesInput,
  RecordTaxInvoiceOutcomesInput,
  RupiahRequired,
  TaxInvoice,
  TaxInvoiceAlreadyExported,
  TaxInvoiceBatchIdInUse,
  TaxInvoiceNotFound,
  type TaxInvoiceOutcome,
  TaxInvoiceOutcomeRefused,
  TaxInvoicesNotReady,
} from "./tax-invoice-contract.ts"
import { makeTaxInvoiceFacts } from "./tax-invoice-facts.ts"
import { assessTaxInvoice } from "./tax-invoice-rules.ts"
import { makeUnitCodeReader } from "./unit-codes.ts"

/** How many invoices Billing answers with at most. */
const listLimit = 500

const live = ["exported", "numbered"]

const storedTaxInvoice = Schema.decodeUnknownSync(TaxInvoice)

const toTaxInvoice = (row: typeof taxInvoices.$inferSelect) =>
  storedTaxInvoice({ ...row, resolvedAt: row.resolvedAt?.toISOString() ?? null })

/** From which state an outcome is taken, and what it writes. */
const transitionOf = (outcome: TaxInvoiceOutcome) =>
  outcome.outcome === "numbered"
    ? { from: "exported", change: { authorityNumber: outcome.authorityNumber } }
    : {
        from: outcome.outcome === "rejected" ? "exported" : "numbered",
        change: { reason: outcome.reason.trim() },
      }

const makeTaxInvoiceService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const ofEntity = legalEntityCommand(authorization)
  const reaching = reachingCommand(authorization)
  const facts = yield* makeTaxInvoiceFacts
  const ownUnitCodes = yield* makeUnitCodeReader

  const unitCodesOf = (tenantId: string) =>
    Effect.map(ownUnitCodes(tenantId), (own) => new Map([...builtInUnitCodes, ...own]))

  type Entity = Parameters<typeof facts.getDocument>[0]["principal"]

  const requireRupiah = Effect.fnUntraced(function* (scope: {
    readonly principal: Entity
    readonly tenantId: string
    readonly legalEntityId: string
  }) {
    const { principal, tenantId, legalEntityId } = scope

    if (!(yield* facts.keepsRupiah({ principal, tenantId }, legalEntityId)))
      return yield* Effect.fail(new RupiahRequired({ tenantId, legalEntityId }))
  })

  /** The invoices of a period that have no tax invoice yet, and what keeps each out of a file. */
  const propose = Effect.fn("TaxInvoiceService.propose")(function* (
    input: Schema.Codec.Encoded<typeof ProposeTaxInvoicesInput>,
  ) {
    const { principal, tenantId, legalEntityId, from, to, sellerPlaceId } = yield* ofEntity(
      ProposeTaxInvoicesInput,
      LocalizationIdCapabilities.taxInvoiceRead,
    )(input)

    const scope = { principal, tenantId }
    yield* requireRupiah({ ...scope, legalEntityId })

    const documents = yield* facts.listDocuments({
      ...scope,
      legalEntityId,
      side: "receivable",
      from,
      to,
    })

    const taken = yield* database.query(
      (db) =>
        db
          .select({ invoiceId: taxInvoices.invoiceId })
          .from(taxInvoices)
          .where(
            and(
              eq(taxInvoices.tenantId, tenantId),
              eq(taxInvoices.legalEntityId, legalEntityId),
              between(taxInvoices.invoiceDate, from, to),
              inArray(taxInvoices.status, live),
            ),
          ),
      "localization_id.tax_invoice.taken",
    )

    const done = new Set(taken.map(({ invoiceId }) => invoiceId))

    const waiting = documents.filter(({ id, kind }) => kind === "customer_invoice" && !done.has(id))

    const gathered = yield* facts.gather(
      scope,
      yield* facts.sellerPlace(scope, legalEntityId, sellerPlaceId),
      waiting,
      yield* unitCodesOf(tenantId),
      new Map(),
    )

    return {
      legalEntityId,
      incomplete: documents.length >= listLimit,
      candidates: gathered.map((known, index) => {
        const { transactionCode, problems } = assessTaxInvoice(known)
        const document = waiting[index]!

        return {
          invoiceId: known.invoiceId,
          number: known.number,
          date: known.date,
          partyId: document.partyId,
          buyerName: known.buyer.name,
          taxBase: document.subtotal,
          tax: document.taxTotal,
          transactionCode,
          problems,
        }
      }),
    }
  })

  const presentBatch = Effect.fnUntraced(function* (batch: typeof taxInvoiceBatches.$inferSelect) {
    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(taxInvoices)
          .where(and(eq(taxInvoices.tenantId, batch.tenantId), eq(taxInvoices.batchId, batch.id)))
          .orderBy(asc(taxInvoices.invoiceDate), asc(taxInvoices.invoiceNumber)),
      "localization_id.tax_invoice.of_batch",
    )

    return {
      batchId: batch.id,
      legalEntityId: batch.legalEntityId,
      createdBy: batch.createdBy,
      createdAt: batch.createdAt.toISOString(),
      taxInvoices: rows.map(toTaxInvoice),
      xml: batch.content,
    }
  })

  const findBatch = (tenantId: string, batchId: string) =>
    database.query(
      (db) =>
        db
          .select()
          .from(taxInvoiceBatches)
          .where(and(eq(taxInvoiceBatches.tenantId, tenantId), eq(taxInvoiceBatches.id, batchId))),
      "localization_id.tax_invoice_batch.read",
    )

  type ExportRequest = Schema.Schema.Type<typeof ExportTaxInvoicesInput>

  /** Reads and judges every invoice of the request; one with a problem stops them all. */
  const prepare = Effect.fnUntraced(function* (request: ExportRequest) {
    const { principal, tenantId, legalEntityId, sellerPlaceId, invoices } = request
    const scope = { principal, tenantId }

    const documents = yield* Effect.forEach(invoices, ({ invoiceId }) =>
      facts.getDocument({ ...scope, invoiceId }),
    )

    // An invoice of another legal entity, or another kind of document, is not one of this request.
    for (const { id, kind, legalEntityId: owner } of documents)
      if (kind !== "customer_invoice" || owner !== legalEntityId)
        return yield* Effect.fail(new TaxInvoiceNotFound({ tenantId, id }))

    const chosen = new Map(
      invoices.flatMap(({ invoiceId, buyerPlaceId }) =>
        buyerPlaceId === undefined ? [] : [[invoiceId, buyerPlaceId] as const],
      ),
    )

    const gathered = yield* facts.gather(
      scope,
      yield* facts.sellerPlace(scope, legalEntityId, sellerPlaceId),
      documents,
      yield* unitCodesOf(tenantId),
      chosen,
    )

    const ready: Array<{
      readonly document: (typeof documents)[number]
      readonly invoice: CoretaxInvoice
    }> = []

    const refused: Array<TaxInvoicesNotReady["invoices"][number]> = []

    for (const [index, known] of gathered.entries()) {
      const { invoice, problems } = assessTaxInvoice(known)

      if (invoice === null) refused.push({ invoiceId: known.invoiceId, problems })
      else ready.push({ document: documents[index]!, invoice })
    }

    return refused.length > 0
      ? yield* Effect.fail(new TaxInvoicesNotReady({ invoices: refused }))
      : ready.toSorted(
          (left, right) =>
            left.invoice.date.localeCompare(right.invoice.date) ||
            left.invoice.reference.localeCompare(right.invoice.reference),
        )
  })

  /** Makes one file of the given invoices, and keeps it with what it says about each. */
  const exportFile = Effect.fn("TaxInvoiceService.export")(function* (
    input: Schema.Codec.Encoded<typeof ExportTaxInvoicesInput>,
  ) {
    const request = yield* ofEntity(
      ExportTaxInvoicesInput,
      LocalizationIdCapabilities.taxInvoiceExport,
    )(input)

    const { principal, tenantId, legalEntityId, batchId, sellerPlaceId, invoices } = request
    const requestHash = yield* sha256Hex(JSON.stringify([legalEntityId, sellerPlaceId, invoices]))
    const inUse = new TaxInvoiceBatchIdInUse({ tenantId, batchId })

    const repeated = Effect.fnUntraced(function* () {
      const [batch] = yield* findBatch(tenantId, batchId)

      if (batch === undefined) return undefined

      return batch.requestHash === requestHash
        ? yield* presentBatch(batch)
        : yield* Effect.fail(inUse)
    })

    const earlier = yield* repeated()

    if (earlier !== undefined) return earlier

    yield* requireRupiah({ principal, tenantId, legalEntityId })
    const ready = yield* prepare(request)
    const sellerTaxNumber = ready[0]!.invoice.sellerPlace.slice(0, 16)

    return yield* database
      .withTransaction(
        Effect.gen(function* () {
          const [batch] = yield* database.query(
            (db) =>
              db
                .insert(taxInvoiceBatches)
                .values({
                  id: batchId,
                  tenantId,
                  legalEntityId,
                  requestHash,
                  content: coretaxXml(
                    sellerTaxNumber,
                    ready.map(({ invoice }) => invoice),
                  ),
                  invoiceCount: ready.length,
                  createdBy: principal.userAccountId,
                })
                .onConflictDoNothing()
                .returning(),
            "localization_id.tax_invoice_batch.insert",
          )

          // The same request at the same moment stored it first.
          if (batch === undefined) return (yield* repeated()) ?? (yield* Effect.fail(inUse))

          yield* database.query(
            (db) =>
              db.insert(taxInvoices).values(
                ready.map(({ document, invoice }) => ({
                  id: uuidv7(),
                  tenantId,
                  batchId,
                  legalEntityId,
                  invoiceId: document.id,
                  invoiceNumber: document.number,
                  invoiceDate: document.invoiceDate,
                  transactionCode: invoice.transactionCode,
                  taxBase: document.subtotal,
                  taxAmount: document.taxTotal,
                })),
              ),
            "localization_id.tax_invoice.insert",
          )

          return yield* presentBatch(batch)
        }),
        "localization_id.tax_invoice.export",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "tax_invoices_live_key")
            ? new TaxInvoiceAlreadyExported({ tenantId })
            : error,
        ),
      )
  })

  const getBatch = Effect.fn("TaxInvoiceService.getBatch")(function* (
    input: Schema.Codec.Encoded<typeof GetTaxInvoiceBatchInput>,
  ) {
    const { decoded, require } = yield* reaching(
      GetTaxInvoiceBatchInput,
      LocalizationIdCapabilities.taxInvoiceRead,
    )(input)

    const { tenantId, batchId } = decoded
    const [batch] = yield* findBatch(tenantId, batchId)

    if (batch === undefined)
      return yield* Effect.fail(new TaxInvoiceNotFound({ tenantId, id: batchId }))

    yield* require(batch.legalEntityId)

    return yield* presentBatch(batch)
  })

  const list = Effect.fn("TaxInvoiceService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListTaxInvoicesInput>,
  ) {
    const { tenantId, legalEntityId, from, to, status } = yield* ofEntity(
      ListTaxInvoicesInput,
      LocalizationIdCapabilities.taxInvoiceRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(taxInvoices)
          .where(
            and(
              eq(taxInvoices.tenantId, tenantId),
              eq(taxInvoices.legalEntityId, legalEntityId),
              between(taxInvoices.invoiceDate, from, to),
              status === undefined ? undefined : eq(taxInvoices.status, status),
            ),
          )
          .orderBy(asc(taxInvoices.invoiceDate), asc(taxInvoices.id))
          .limit(2 * listLimit),
      "localization_id.tax_invoice.list",
    )

    return rows.map(toTaxInvoice)
  })

  /** Records what became of tax invoices in Coretax, all of them or none. */
  const record = Effect.fn("TaxInvoiceService.record")(function* (
    input: Schema.Codec.Encoded<typeof RecordTaxInvoiceOutcomesInput>,
  ) {
    const { principal, tenantId, legalEntityId, outcomes } = yield* ofEntity(
      RecordTaxInvoiceOutcomesInput,
      LocalizationIdCapabilities.taxInvoiceExport,
    )(input)

    const recordOne = Effect.fnUntraced(function* (outcome: TaxInvoiceOutcome) {
      const { taxInvoiceId } = outcome
      const { from, change } = transitionOf(outcome)

      const mine = and(
        eq(taxInvoices.tenantId, tenantId),
        eq(taxInvoices.legalEntityId, legalEntityId),
        eq(taxInvoices.id, taxInvoiceId),
      )

      const [changed] = yield* database.query(
        (db) =>
          db
            .update(taxInvoices)
            .set({
              ...change,
              status: outcome.outcome,
              resolvedBy: principal.userAccountId,
              resolvedAt: new Date(),
            })
            .where(and(mine, eq(taxInvoices.status, from)))
            .returning(),
        "localization_id.tax_invoice.resolve",
      )

      if (changed !== undefined) return toTaxInvoice(changed)

      const [current] = yield* database.query(
        (db) => db.select().from(taxInvoices).where(mine),
        "localization_id.tax_invoice.read",
      )

      if (current === undefined)
        return yield* Effect.fail(new TaxInvoiceNotFound({ tenantId, id: taxInvoiceId }))

      // A repeated request finds what it recorded before.
      const same =
        current.status === outcome.outcome &&
        Object.entries(change).every(
          ([key, value]) => value === (key === "reason" ? current.reason : current.authorityNumber),
        )

      return same
        ? toTaxInvoice(current)
        : yield* Effect.fail(new TaxInvoiceOutcomeRefused({ tenantId, taxInvoiceId }))
    })

    const refusedNumber = ["tax_invoices_authority_number_key", "23505"] as const
    const wrongNumber = ["tax_invoices_authority_number_check", "23514"] as const

    return yield* database.withTransaction(
      Effect.forEach(outcomes, (outcome) =>
        recordOne(outcome).pipe(
          Effect.mapError((error) =>
            [refusedNumber, wrongNumber].some(([constraint, code]) =>
              isDatabaseConstraint(error, constraint, code),
            )
              ? new TaxInvoiceOutcomeRefused({ tenantId, taxInvoiceId: outcome.taxInvoiceId })
              : error,
          ),
        ),
      ),
      "localization_id.tax_invoice.record",
    )
  })

  return { propose, export: exportFile, getBatch, list, record }
})

export type TaxInvoiceService = Effect.Success<typeof makeTaxInvoiceService>

/** Indonesian output tax invoices of customer invoices, exchanged with Coretax by file (ADR-0206). */
export const TaxInvoiceService = Context.Service<TaxInvoiceService>(
  "tumaata/IndonesianTaxInvoiceService",
)

export const TaxInvoicesLive = Layer.effect(TaxInvoiceService, makeTaxInvoiceService)
