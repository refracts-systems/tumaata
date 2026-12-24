import { and, asc, between, desc, eq, inArray, isNull, lte } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { ExchangeRateService, GeneralLedgerService } from "../../../erp/modules/accounting/mod.ts"
import { type BillingDocument, BillingService } from "../../../erp/modules/billing/mod.ts"
import { PartyService } from "../../../erp/modules/party/mod.ts"
import { ProductService } from "../../../erp/modules/product/mod.ts"
import {
  Database,
  formatSignedMinor,
  isDatabaseConstraint,
  requireExactMajorToMinor,
  sha256Hex,
} from "../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  legalEntityCommand,
  reachingCommand,
  scopedCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { NumberingService } from "../../../framework/modules/numbering/mod.ts"
import { withholdingLines, withholdingObjects, withholdings } from "../db/schema.ts"
import { LocalizationIdCapabilities } from "./capabilities.ts"
import { npwpOf } from "./identifiers.ts"
import { RupiahRequired } from "./tax-invoice-contract.ts"
import {
  CancelWithholdingInput,
  LineAlreadyWithheld,
  ListWithholdingObjectsInput,
  ListWithholdingsInput,
  RecordCertificateInput,
  SetWithholdingObjectInput,
  WithholdFromBillInput,
  Withholding,
  WithholdingConflict,
  WithholdingIdInUse,
  WithholdingNotFound,
  WithholdingObject,
  WithholdingObjectUnknown,
  WithholdingRefused,
} from "./withholding-contract.ts"
import { withheldAmount } from "./withholding-rules.ts"

/** How many documents Billing answers with at most. */
const listLimit = 500

const sourceType = "localization_id.withholding"

const minor = (value: string) => requireExactMajorToMinor(value, 2)

const major = (value: bigint) => formatSignedMinor(value, 2)

const toWithholding = Schema.decodeUnknownSync(Withholding)

const toObject = Schema.decodeUnknownSync(WithholdingObject)

type Refusal = WithholdingRefused["reason"]

/** The lines a request names, or why the bill cannot be withheld from. */
const linesOf = (
  bill: BillingDocument,
  { lineIds, withheldOn }: Schema.Schema.Type<typeof WithholdFromBillInput>,
): { readonly net: bigint } | { readonly refused: Refusal } => {
  if (bill.kind !== "supplier_bill" || bill.openedOn !== undefined) return { refused: "not_a_bill" }

  if (withheldOn < bill.invoiceDate) return { refused: "before_the_bill" }

  const named = bill.lines.filter(({ id }) => lineIds.includes(id))

  return named.length === lineIds.length
    ? { net: named.reduce((sum, line) => sum + minor(line.netAmount), 0n) }
    : { refused: "line_unknown" }
}

const makeWithholdingService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const ofTenant = scopedCommand(authorization)
  const ofEntity = legalEntityCommand(authorization)
  const reaching = reachingCommand(authorization)
  const billing = yield* BillingService
  const ledger = yield* GeneralLedgerService
  const numbering = yield* NumberingService
  const parties = yield* PartyService
  const products = yield* ProductService
  const currencies = yield* ExchangeRateService

  const listObjects = Effect.fn("WithholdingService.listObjects")(function* (
    input: Schema.Codec.Encoded<typeof ListWithholdingObjectsInput>,
  ) {
    const { tenantId } = yield* ofTenant(
      ListWithholdingObjectsInput,
      LocalizationIdCapabilities.setupApply,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(withholdingObjects)
          .where(eq(withholdingObjects.tenantId, tenantId))
          .orderBy(asc(withholdingObjects.code), asc(withholdingObjects.effectiveFrom)),
      "localization_id.withholding_object.list",
    )

    return rows.map((row) => toObject(row))
  })

  const setObject = Effect.fn("WithholdingService.setObject")(function* (
    input: Schema.Codec.Encoded<typeof SetWithholdingObjectInput>,
  ) {
    const { principal, tenantId, code, effectiveFrom, ...fields } = yield* ofTenant(
      SetWithholdingObjectInput,
      LocalizationIdCapabilities.setupApply,
    )(input)

    const change = { ...fields, updatedBy: principal.userAccountId, updatedAt: new Date() }

    const [row] = yield* database.query(
      (db) =>
        db
          .insert(withholdingObjects)
          .values({ tenantId, code, effectiveFrom, ...change })
          .onConflictDoUpdate({
            target: [
              withholdingObjects.tenantId,
              withholdingObjects.code,
              withholdingObjects.effectiveFrom,
            ],
            set: change,
          })
          .returning(),
      "localization_id.withholding_object.set",
    )

    return toObject(row)
  })

  const objectOn = Effect.fnUntraced(function* (tenantId: string, code: string, on: string) {
    const [object] = yield* database.query(
      (db) =>
        db
          .select()
          .from(withholdingObjects)
          .where(
            and(
              eq(withholdingObjects.tenantId, tenantId),
              eq(withholdingObjects.code, code),
              lte(withholdingObjects.effectiveFrom, on),
            ),
          )
          .orderBy(desc(withholdingObjects.effectiveFrom))
          .limit(1),
      "localization_id.withholding_object.on",
    )

    return object ?? (yield* Effect.fail(new WithholdingObjectUnknown({ tenantId, code, on })))
  })

  const find = Effect.fnUntraced(function* (tenantId: string, id: string) {
    const [row] = yield* database.query(
      (db) =>
        db
          .select()
          .from(withholdings)
          .where(and(eq(withholdings.tenantId, tenantId), eq(withholdings.id, id)))
          .for("update"),
      "localization_id.withholding.read",
    )

    return row
  })

  type Request = Schema.Schema.Type<typeof WithholdFromBillInput>

  /** What the tax is calculated from: the lines without VAT, or the part that somebody names. */
  const baseOf = Effect.fnUntraced(function* (request: Request, bill: BillingDocument) {
    const { principal, tenantId, billId, base } = request

    const refuse = (reason: Refusal) =>
      Effect.fail(new WithholdingRefused({ tenantId, billId, reason }))

    const lines = linesOf(bill, request)

    if ("refused" in lines) return yield* refuse(lines.refused)

    if (base !== undefined)
      return minor(base) > lines.net ? yield* refuse("base_above_lines") : minor(base)

    const credits = yield* billing.listDocuments({
      principal,
      tenantId,
      legalEntityId: bill.legalEntityId,
      creditedInvoiceId: billId,
    })

    return credits.length > 0 ? yield* refuse("base_needed") : lines.net
  })

  const requireRupiah = Effect.fnUntraced(function* (
    { principal, tenantId }: Request,
    legalEntityId: string,
  ) {
    const kept = yield* currencies.legalEntityCurrencies({
      principal,
      tenantId,
      legalEntityIds: [legalEntityId],
    })

    if (kept.get(legalEntityId) !== "IDR")
      return yield* Effect.fail(new RupiahRequired({ tenantId, legalEntityId }))
  })

  const isIdentified = ({ principal, tenantId }: Request, partyId: string) =>
    parties
      .getDetail({ principal, tenantId, partyId })
      .pipe(
        Effect.map(
          ({ party, identifiers }) =>
            npwpOf(identifiers) !== undefined ||
            (party.kind === "person" && identifiers.some(({ scheme }) => scheme === "NIK")),
        ),
      )

  /** Keeps income tax back from a bill: less is owed to the supplier, and as much to the authority. */
  const withhold = Effect.fn("WithholdingService.withhold")(function* (
    input: Schema.Codec.Encoded<typeof WithholdFromBillInput>,
  ) {
    const { decoded, require } = yield* reaching(
      WithholdFromBillInput,
      LocalizationIdCapabilities.withholdingRecord,
    )(input)

    const { principal, tenantId, withholdingId, billId, lineIds, objectCode, withheldOn } = decoded
    const scope = { principal, tenantId }

    const requestHash = yield* sha256Hex(
      JSON.stringify([billId, lineIds.toSorted(), objectCode, withheldOn, decoded.base ?? null]),
    )

    const record = Effect.gen(function* () {
      const bill = yield* billing.getDocument({ ...scope, invoiceId: billId })
      const { legalEntityId, partyId } = bill
      yield* require(legalEntityId)

      // Two equal requests at once wait for each other here; the second then finds the first.
      const { number } = yield* numbering.allocate({
        tenantId,
        scopeId: legalEntityId,
        documentType: sourceType,
        documentId: withholdingId,
        documentDate: withheldOn,
        prefix: "PPH/",
      })

      const recorded = yield* find(tenantId, withholdingId)

      if (recorded !== undefined)
        return recorded.requestHash === requestHash
          ? toWithholding(recorded)
          : yield* Effect.fail(new WithholdingIdInUse({ tenantId, withholdingId }))

      yield* requireRupiah(decoded, legalEntityId)
      const base = yield* baseOf(decoded, bill)
      const object = yield* objectOn(tenantId, objectCode, withheldOn)

      const { rate, amount } = withheldAmount({
        base,
        rate: object.rate,
        doubled: object.doubledWithoutNumber && !(yield* isIdentified(decoded, partyId)),
      })

      if (amount === 0n)
        return yield* Effect.fail(
          new WithholdingRefused({ tenantId, billId, reason: "nothing_to_withhold" }),
        )

      const journal = yield* ledger.postDocumentEntry({
        ...scope,
        legalEntityId,
        postingDate: withheldOn,
        reference: `localization_id/withholding/${withholdingId}`,
        description: number,
        source: { type: sourceType, id: withholdingId },
        lines: [
          { role: "payable", debit: major(amount), credit: "0" },
          { accountId: object.accountId, debit: "0", credit: major(amount) },
        ],
      })

      yield* billing.applySettlement({
        ...scope,
        invoiceId: billId,
        amount: major(amount),
        source: { type: sourceType, id: withholdingId },
        settledOn: withheldOn,
      })

      const [row] = yield* database.query(
        (db) =>
          db
            .insert(withholdings)
            .values({
              id: withholdingId,
              tenantId,
              legalEntityId,
              number,
              requestHash,
              billId,
              billNumber: bill.number,
              partyId,
              withheldOn,
              objectCode,
              objectName: object.name,
              base: major(base),
              rate,
              amount: major(amount),
              accountId: object.accountId,
              journalEntryId: journal.id,
              createdBy: principal.userAccountId,
            })
            .returning(),
        "localization_id.withholding.insert",
      )

      yield* database.query(
        (db) =>
          db
            .insert(withholdingLines)
            .values(lineIds.map((billLineId) => ({ tenantId, withholdingId, billLineId }))),
        "localization_id.withholding_line.insert",
      )

      return toWithholding(row)
    })

    return yield* database.withTransaction(record, "localization_id.withholding.atomic").pipe(
      Effect.mapError((error) => {
        if (isDatabaseConstraint(error, "withholding_lines_live_key"))
          return new LineAlreadyWithheld({ tenantId, billId })

        return isDatabaseConstraint(error, "withholdings_pkey")
          ? new WithholdingIdInUse({ tenantId, withholdingId })
          : error
      }),
    )
  })

  /** The locked withholding, when the caller reaches its legal entity. */
  const reach = Effect.fnUntraced(function* <E, R>(
    tenantId: string,
    withholdingId: string,
    require: (legalEntityId: string) => Effect.Effect<void, E, R>,
  ) {
    const row = yield* find(tenantId, withholdingId)

    if (row === undefined)
      return yield* Effect.fail(new WithholdingNotFound({ tenantId, withholdingId }))

    yield* require(row.legalEntityId)

    return row
  })

  const change = Effect.fnUntraced(function* (
    tenantId: string,
    id: string,
    values: Partial<typeof withholdings.$inferInsert>,
  ) {
    const [row] = yield* database.query(
      (db) =>
        db
          .update(withholdings)
          .set(values)
          .where(and(eq(withholdings.tenantId, tenantId), eq(withholdings.id, id)))
          .returning(),
      "localization_id.withholding.change",
    )

    return toWithholding(row)
  })

  /** Undoes a withholding: the supplier is owed the amount again, and the lines are free. */
  const cancel = Effect.fn("WithholdingService.cancel")(function* (
    input: Schema.Codec.Encoded<typeof CancelWithholdingInput>,
  ) {
    const { decoded, require } = yield* reaching(
      CancelWithholdingInput,
      LocalizationIdCapabilities.withholdingRecord,
    )(input)

    const { principal, tenantId, withholdingId, cancelledOn } = decoded
    const scope = { principal, tenantId }
    const reason = decoded.reason.trim()

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const row = yield* reach(tenantId, withholdingId, require)
        const same = row.cancelledOn === cancelledOn && row.cancelReason === reason

        if (same) return toWithholding(row)

        if (row.cancelledOn !== null || cancelledOn < row.withheldOn)
          return yield* Effect.fail(new WithholdingConflict({ tenantId, withholdingId }))

        const journal = yield* ledger.postDocumentEntry({
          ...scope,
          legalEntityId: row.legalEntityId,
          postingDate: cancelledOn,
          reference: `localization_id/withholding/${withholdingId}/cancel`,
          description: `${row.number}: ${reason}`.slice(0, 500),
          source: { type: `${sourceType}_cancellation`, id: withholdingId },
          lines: [
            { accountId: row.accountId, debit: row.amount, credit: "0" },
            { role: "payable", debit: "0", credit: row.amount },
          ],
        })

        yield* billing.releaseSettlement({
          ...scope,
          invoiceId: row.billId,
          source: { type: sourceType, id: withholdingId },
          releasedOn: cancelledOn,
        })

        yield* database.query(
          (db) =>
            db
              .update(withholdingLines)
              .set({ live: false })
              .where(
                and(
                  eq(withholdingLines.tenantId, tenantId),
                  eq(withholdingLines.withholdingId, withholdingId),
                ),
              ),
          "localization_id.withholding_line.release",
        )

        return yield* change(tenantId, withholdingId, {
          cancelledOn,
          cancelReason: reason,
          cancelJournalEntryId: journal.id,
        })
      }),
      "localization_id.withholding_cancellation.atomic",
    )
  })

  const recordCertificate = Effect.fn("WithholdingService.recordCertificate")(function* (
    input: Schema.Codec.Encoded<typeof RecordCertificateInput>,
  ) {
    const { decoded, require } = yield* reaching(
      RecordCertificateInput,
      LocalizationIdCapabilities.withholdingRecord,
    )(input)

    const { tenantId, withholdingId, certificateNumber } = decoded
    const conflict = new WithholdingConflict({ tenantId, withholdingId })

    return yield* database
      .withTransaction(
        Effect.gen(function* () {
          const row = yield* reach(tenantId, withholdingId, require)

          if (row.certificateNumber === certificateNumber) return toWithholding(row)

          return row.certificateNumber !== null || row.cancelledOn !== null
            ? yield* Effect.fail(conflict)
            : yield* change(tenantId, withholdingId, { certificateNumber })
        }),
        "localization_id.withholding_certificate.atomic",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "withholdings_certificate_key") ? conflict : error,
        ),
      )
  })

  /** What was withheld in a period, with what was cancelled, to declare and to pay. */
  const list = Effect.fn("WithholdingService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListWithholdingsInput>,
  ) {
    const { tenantId, legalEntityId, from, to } = yield* ofEntity(
      ListWithholdingsInput,
      LocalizationIdCapabilities.withholdingRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(withholdings)
          .where(
            and(
              eq(withholdings.tenantId, tenantId),
              eq(withholdings.legalEntityId, legalEntityId),
              between(withholdings.withheldOn, from, to),
            ),
          )
          .orderBy(asc(withholdings.withheldOn), asc(withholdings.number)),
      "localization_id.withholding.list",
    )

    return rows.map((row) => toWithholding(row))
  })

  /** Service lines of supplier bills that nobody withheld from. Whether to is a person's call. */
  const listUnwithheld = Effect.fn("WithholdingService.listUnwithheld")(function* (
    input: Schema.Codec.Encoded<typeof ListWithholdingsInput>,
  ) {
    const { principal, tenantId, legalEntityId, from, to } = yield* ofEntity(
      ListWithholdingsInput,
      LocalizationIdCapabilities.withholdingRead,
    )(input)

    const scope = { principal, tenantId }

    const documents = yield* billing.listDocuments({
      ...scope,
      legalEntityId,
      side: "payable",
      from,
      to,
    })

    const lines = documents.flatMap((bill) =>
      bill.kind === "supplier_bill" ? bill.lines.map((line) => ({ bill, line })) : [],
    )

    const productIds = [
      ...new Set(lines.flatMap(({ line }) => (line.productId === null ? [] : [line.productId]))),
    ]

    const services = new Set(
      (yield* Effect.forEach(
        productIds,
        (productId) => products.getProduct({ ...scope, productId }),
        { concurrency: 4 },
      )).flatMap(({ id, type }) => (type === "service" ? [id] : [])),
    )

    const withheld = yield* database.query(
      (db) =>
        db
          .select({ lineId: withholdingLines.billLineId })
          .from(withholdingLines)
          .innerJoin(
            withholdings,
            and(
              eq(withholdings.tenantId, withholdingLines.tenantId),
              eq(withholdings.id, withholdingLines.withholdingId),
            ),
          )
          .where(
            and(
              eq(withholdingLines.tenantId, tenantId),
              inArray(
                withholdings.billId,
                documents.map(({ id }) => id),
              ),
              isNull(withholdings.cancelledOn),
            ),
          ),
      "localization_id.withholding_line.covered",
    )

    const covered = new Set(withheld.map(({ lineId }) => lineId))

    return {
      incomplete: documents.length >= listLimit,
      lines: lines.flatMap(({ bill, line }) =>
        line.productId === null || !services.has(line.productId) || covered.has(line.id)
          ? []
          : [
              {
                billId: bill.id,
                billNumber: bill.number,
                billDate: bill.invoiceDate,
                partyId: bill.partyId,
                lineId: line.id,
                description: line.description,
                netAmount: line.netAmount,
              },
            ],
      ),
    }
  })

  return { listObjects, setObject, withhold, cancel, recordCertificate, list, listUnwithheld }
})

export type WithholdingService = Effect.Success<typeof makeWithholdingService>

/** Income tax that is withheld from suppliers and owed to the Indonesian authority (ADR-0208). */
export const WithholdingService = Context.Service<WithholdingService>(
  "tumaata/IndonesianWithholdingService",
)

export const WithholdingsLive = Layer.effect(WithholdingService, makeWithholdingService)
