import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { Database, parseCsv, SpreadsheetReader } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { BillingOpeningService, OpeningItemAlreadyLoaded } from "../../billing/mod.ts"
import { OpeningStockAlreadyLoaded, StockKeepingService } from "../../inventory/mod.ts"
import { PartyContactService, PartyPrimaryAddressExists, PartyService } from "../../party/mod.ts"
import { ProductAlreadyExists, ProductService } from "../../product/mod.ts"
import { SalesDocumentService } from "../../sales/mod.ts"
import {
  PartyTermAlreadyAssigned,
  PaymentTermAlreadyExists,
  SettlementService,
} from "../../settlement/mod.ts"
import { AddressLayout, AddressMappingRevision, planAddresses } from "./address-import.ts"
import { OnboardingCapabilities } from "./capabilities.ts"
import {
  ApplyImportInput,
  type ApplyImportResult,
  GetImportBatchInput,
  type ImportBatch,
  type ImportBatchSummary,
  type ImportObjectKind,
  type ImportRehearsal,
  type ImportRow,
  type ImportRowStatus,
  type ImportRowError,
  ListImportRowsInput,
  MaxImportRows,
  OnboardingService,
  RehearseImportInput,
  StageImportInput,
} from "./contract.ts"
import { sha256Hex, sha256HexOfText } from "./checksum.ts"
import {
  ImportBatchHasBlockingErrors,
  ImportBatchNotRehearsed,
  ImportFileInvalid,
  SourceIdentityAlreadyMapped,
  SourceRecordMappedConcurrently,
  UnsupportedMappingRevision,
} from "./errors.ts"
import { readImportFile } from "./import-file.ts"
import { OpenItemLayout, OpenItemMappingRevision, planOpenItems } from "./open-item-import.ts"
import {
  OpeningStockLayout,
  OpeningStockMappingRevision,
  planOpeningStock,
} from "./opening-stock-import.ts"
import { PartyLayout, PartyMappingRevision, planParties } from "./party-import.ts"
import { planPrices, PriceLayout, PriceMappingRevision } from "./price-import.ts"
import { planProducts, ProductLayout, ProductMappingRevision } from "./product-import.ts"
import {
  PartyTermLayout,
  PartyTermMappingRevision,
  PaymentTermLayout,
  PaymentTermMappingRevision,
  planPartyTerms,
  planPaymentTerms,
} from "./term-import.ts"
import type { OnboardingStore, StoredImportRow } from "./store.ts"

const sourceRecordChanged: ImportRowError = {
  field: null,
  code: "source_record_changed",
  message:
    "The source record was imported before with different content. Updates are not applied by this import.",
}

/** Errors that say what the owners held at the time, so a later rehearsal checks the row again. */
const ownerStateErrors: ReadonlySet<ImportRowError["code"]> = new Set([
  "code_taken",
  "price_list_unknown",
  "product_unknown",
  "price_taken",
  "date_passed",
  "party_unknown",
  "primary_taken",
  "term_unknown",
  "term_taken",
  "legal_entity_unknown",
  "document_taken",
  "currency_mismatch",
  "warehouse_unknown",
  "item_unknown",
  "identity_mismatch",
  "position_taken",
])

/** Every layout has this column, so it tells the header apart. */
const namesSourceId = (names: ReadonlyArray<string>) =>
  names.some((name) => name.trim().toLowerCase() === "source_id")

/** The mapping revision that reads each object kind. */
const mappingRevisions = {
  party: PartyMappingRevision,
  product: ProductMappingRevision,
  price: PriceMappingRevision,
  address: AddressMappingRevision,
  payment_term: PaymentTermMappingRevision,
  party_term: PartyTermMappingRevision,
  open_item: OpenItemMappingRevision,
  opening_stock: OpeningStockMappingRevision,
} as const satisfies Record<ImportObjectKind, string>

const readRows = (
  objectKind: ImportObjectKind,
  tenantId: string,
  records: Parameters<typeof readImportFile>[1],
) => {
  switch (objectKind) {
    case "party":
      return readImportFile(tenantId, records, PartyLayout)
    case "product":
      return readImportFile(tenantId, records, ProductLayout)
    case "price":
      return readImportFile(tenantId, records, PriceLayout)
    case "address":
      return readImportFile(tenantId, records, AddressLayout)
    case "payment_term":
      return readImportFile(tenantId, records, PaymentTermLayout)
    case "party_term":
      return readImportFile(tenantId, records, PartyTermLayout)
    case "open_item":
      return readImportFile(tenantId, records, OpenItemLayout)
    case "opening_stock":
      return readImportFile(tenantId, records, OpeningStockLayout)
  }
}

const toImportRow = (row: StoredImportRow): ImportRow => ({
  rowNumber: row.rowNumber,
  // Older staged batches may still contain an invalid row's source id.
  sourceId: row.status === "invalid" ? "" : row.sourceId,
  status: row.status,
  errors: row.errors,
  nativeId: row.nativeId,
})

export const makeOnboardingServiceFromStore = <R>(
  store: Effect.Effect<OnboardingStore, never, R>,
) =>
  Effect.gen(function* () {
    const onboardingStore = yield* store
    const authorization = yield* AuthorizationService
    const party = yield* PartyService
    const products = yield* ProductService
    const stock = yield* StockKeepingService
    const sales = yield* SalesDocumentService
    const contacts = yield* PartyContactService
    const settlement = yield* SettlementService
    const opening = yield* BillingOpeningService
    const spreadsheets = yield* SpreadsheetReader
    const databaseOption = yield* Effect.serviceOption(Database)
    const authorized = scopedCommand(authorization)

    /** Every row of a batch in one status; a batch holds at most `MaxImportRows`. */
    const allRows = (tenantId: string, batchId: string, status: ImportRowStatus) =>
      onboardingStore.listRows(tenantId, batchId, status, 0, MaxImportRows)

    /** The records of the file, and the checksum that names it. The schema requires one format. */
    const openFile = Effect.fn("OnboardingService.openFile")(function* ({
      tenantId,
      csv = "",
      xlsx,
    }: Schema.Schema.Type<typeof StageImportInput>) {
      const invalid = (reason: ImportFileInvalid["reason"]) =>
        new ImportFileInvalid({ tenantId, reason, column: null })

      if (xlsx === undefined) {
        const { records } = yield* parseCsv(csv, namesSourceId).pipe(
          Effect.mapError(() => invalid("malformed_csv")),
        )

        return { records, checksum: yield* sha256HexOfText(csv) }
      }

      // The header, the rows of a full batch, and one more that shows it is over the limit.
      const records = yield* spreadsheets
        .readFirstSheet(xlsx, MaxImportRows + 2)
        .pipe(
          Effect.mapError(({ reason }) =>
            invalid(reason === "unreadable" ? "unreadable_xlsx" : reason),
          ),
        )

      return { records, checksum: yield* sha256Hex(xlsx) }
    })

    /** The rows whose source record no import has created yet. */
    const withoutIdentity = Effect.fn("OnboardingService.withoutIdentity")(function* (
      batch: ImportBatch,
      rows: ReadonlyArray<StoredImportRow>,
    ) {
      const identities = yield* onboardingStore.findIdentities(
        batch.tenantId,
        batch.sourceInstance,
        batch.objectKind,
        rows.map((row) => row.sourceId),
      )

      const mapped = new Set(identities.map((identity) => identity.sourceId))

      return rows.filter((row) => !mapped.has(row.sourceId))
    })

    /** What to do with new rows: the owner commands of each, or why the owner would refuse it. */
    const plan = Effect.fn("OnboardingService.plan")(function* (
      batch: ImportBatch,
      { principal, tenantId, today }: Schema.Schema.Type<typeof RehearseImportInput>,
      rows: ReadonlyArray<StoredImportRow>,
    ) {
      const scope = { principal, tenantId, today }

      const findParties = (sourceIds: ReadonlyArray<string>) =>
        onboardingStore
          .findIdentities(tenantId, batch.sourceInstance, "party", [...new Set(sourceIds)])
          .pipe(
            Effect.map(
              (found) => new Map(found.map(({ sourceId, nativeId }) => [sourceId, nativeId])),
            ),
          )

      switch (batch.objectKind) {
        case "party":
          return yield* planParties(party, scope, rows)
        case "product":
          return yield* planProducts(products, stock, scope, rows)
        case "price":
          return yield* planPrices(sales, products, scope, rows)
        case "address":
          return yield* planAddresses(contacts, findParties, scope, rows)
        case "payment_term":
          return yield* planPaymentTerms(settlement, scope, rows)
        case "party_term":
          return yield* planPartyTerms(settlement, findParties, scope, rows)
        case "open_item":
          return yield* planOpenItems(opening, party, findParties, scope, rows)
        case "opening_stock":
          return yield* planOpeningStock(stock, scope, rows)
      }
    })

    const summarize = Effect.fn("OnboardingService.summarize")(function* (batch: ImportBatch) {
      const counts = yield* onboardingStore.countRows(batch.tenantId, batch.id)

      return { batch, ...counts } satisfies ImportBatchSummary
    })

    const stage = Effect.fn("OnboardingService.stage")(function* (
      input: Schema.Codec.Encoded<typeof StageImportInput>,
    ) {
      const decoded = yield* authorized(StageImportInput, OnboardingCapabilities.importStage)(input)

      if (decoded.mappingRevision !== mappingRevisions[decoded.objectKind]) {
        return yield* Effect.fail(
          new UnsupportedMappingRevision({
            tenantId: decoded.tenantId,
            objectKind: decoded.objectKind,
            mappingRevision: decoded.mappingRevision,
          }),
        )
      }

      const { records, checksum: fileChecksum } = yield* openFile(decoded)

      const drafts = yield* readRows(decoded.objectKind, decoded.tenantId, records)

      const { batch, created } = yield* onboardingStore.stageBatch(
        {
          tenantId: decoded.tenantId,
          sourceInstance: decoded.sourceInstance,
          sourceVersion: decoded.sourceVersion ?? null,
          objectKind: decoded.objectKind,
          fileChecksum,
          mappingRevision: decoded.mappingRevision,
          uploadedBy: decoded.principal.userAccountId,
        },
        drafts,
      )

      return { alreadyStaged: !created, summary: yield* summarize(batch) }
    })

    const getBatch = Effect.fn("OnboardingService.getBatch")(function* (
      input: Schema.Codec.Encoded<typeof GetImportBatchInput>,
    ) {
      const decoded = yield* authorized(
        GetImportBatchInput,
        OnboardingCapabilities.importRead,
      )(input)

      return yield* summarize(yield* onboardingStore.getBatch(decoded.tenantId, decoded.batchId))
    })

    const listRows = Effect.fn("OnboardingService.listRows")(function* (
      input: Schema.Codec.Encoded<typeof ListImportRowsInput>,
    ) {
      const decoded = yield* authorized(
        ListImportRowsInput,
        OnboardingCapabilities.importRead,
      )(input)

      yield* onboardingStore.getBatch(decoded.tenantId, decoded.batchId)

      const rows = yield* onboardingStore.listRows(
        decoded.tenantId,
        decoded.batchId,
        decoded.status,
        decoded.afterRowNumber ?? 0,
        decoded.limit ?? 200,
      )

      return rows.map(toImportRow)
    })

    const rehearse = Effect.fn("OnboardingService.rehearse")(function* (
      input: Schema.Codec.Encoded<typeof RehearseImportInput>,
    ) {
      const decoded = yield* authorized(
        RehearseImportInput,
        OnboardingCapabilities.importRehearse,
      )(input)

      const { tenantId, batchId } = decoded
      const batch = yield* onboardingStore.getBatch(tenantId, batchId)
      const startedAt = yield* Clock.currentTimeMillis

      const reopened = (yield* allRows(tenantId, batchId, "invalid")).filter((row) =>
        row.errors.every((error) => ownerStateErrors.has(error.code)),
      )

      const pending = [...(yield* allRows(tenantId, batchId, "pending")), ...reopened]

      const identities = yield* onboardingStore.findIdentities(
        tenantId,
        batch.sourceInstance,
        batch.objectKind,
        pending.map((row) => row.sourceId),
      )

      const mapped = new Map(identities.map((identity) => [identity.sourceId, identity]))

      const known = pending.filter((row) => mapped.has(row.sourceId))

      const changed = known.filter(
        (row) => mapped.get(row.sourceId)?.contentHash !== row.contentHash,
      )

      const { refused } = yield* plan(
        batch,
        decoded,
        pending.filter((row) => !mapped.has(row.sourceId)),
      )

      // Only the rehearsal's own bookkeeping is written: no owner command runs and no event is published.
      yield* onboardingStore.markRowsInvalid(
        tenantId,
        batchId,
        [
          ...changed.map((row) => ({ rowNumber: row.rowNumber, errors: [sourceRecordChanged] })),
          ...refused,
        ],
        reopened.map((row) => row.rowNumber),
      )

      const counts = yield* onboardingStore.countRows(tenantId, batchId)
      const invalid = yield* allRows(tenantId, batchId, "invalid")

      const tally = new Map<ImportRowError["code"], number>()

      for (const error of invalid.flatMap((row) => row.errors)) {
        tally.set(error.code, (tally.get(error.code) ?? 0) + 1)
      }

      const finishedAt = yield* Clock.currentTimeMillis

      const rehearsal: ImportRehearsal = {
        rows: batch.rowCount,
        accepted: pending.length - known.length - refused.length,
        alreadyMapped: known.length - changed.length,
        alreadyApplied: counts.applied,
        blocking: counts.invalid,
        errors: [...tally]
          .map(([code, count]) => ({ code, count }))
          .toSorted((left, right) => left.code.localeCompare(right.code)),
        durationMs: finishedAt - startedAt,
      }

      yield* onboardingStore.saveRehearsal(tenantId, batchId, rehearsal)

      return yield* summarize(yield* onboardingStore.getBatch(tenantId, batchId))
    })

    const apply = Effect.fn("OnboardingService.apply")(function* (
      input: Schema.Codec.Encoded<typeof ApplyImportInput>,
    ) {
      const decoded = yield* authorized(ApplyImportInput, OnboardingCapabilities.importApply)(input)
      const { tenantId, batchId } = decoded
      const batch = yield* onboardingStore.getBatch(tenantId, batchId)

      if (batch.status === "staged") {
        return yield* Effect.fail(new ImportBatchNotRehearsed({ tenantId, batchId }))
      }

      const counts = yield* onboardingStore.countRows(tenantId, batchId)

      if (counts.invalid > 0) {
        return yield* Effect.fail(
          new ImportBatchHasBlockingErrors({ tenantId, batchId, invalidRows: counts.invalid }),
        )
      }

      const pending = yield* allRows(tenantId, batchId, "pending")

      const planned = yield* plan(batch, decoded, yield* withoutIdentity(batch, pending))
      const { creates } = planned

      // Another apply may have created a record between the two reads; such a row links below.
      const refusedRows = new Map(planned.refused.map((row) => [row.rowNumber, row]))

      const stillNew = yield* withoutIdentity(
        batch,
        pending.filter((row) => refusedRows.has(row.rowNumber)),
      )

      const refused = stillNew.flatMap((row) => refusedRows.get(row.rowNumber) ?? [])

      // The owners changed since the rehearsal: name the rows and create nothing.
      if (refused.length > 0) {
        yield* onboardingStore.markRowsInvalid(tenantId, batchId, refused)

        return yield* Effect.fail(
          new ImportBatchHasBlockingErrors({ tenantId, batchId, invalidRows: refused.length }),
        )
      }

      /**
       * One record, one transaction: the owner command, the identity-map entry, and the row's
       * checkpoint commit together or not at all, so no crash can leave a created record that the
       * map does not know. The map's unique key rejects a concurrent second creation.
       */
      const applyOnce = (row: StoredImportRow) =>
        Effect.gen(function* () {
          const [existing] = yield* onboardingStore.findIdentities(
            tenantId,
            batch.sourceInstance,
            batch.objectKind,
            [row.sourceId],
          )

          const record = {
            batch,
            rowNumber: row.rowNumber,
            sourceId: row.sourceId,
            contentHash: row.contentHash,
          }

          if (existing === undefined) {
            const create = creates.get(row.rowNumber)

            // Identities are never removed, so a row without one was planned before this apply.
            if (create === undefined) return yield* Effect.die("the row was not planned")

            const nativeId = yield* create
            yield* onboardingStore.recordApplied({ ...record, nativeId, newIdentity: true })

            return "created" as const
          }

          if (existing.contentHash !== row.contentHash) {
            yield* onboardingStore.markRowsInvalid(tenantId, batchId, [
              { rowNumber: row.rowNumber, errors: [sourceRecordChanged] },
            ])

            return "changed" as const
          }

          yield* onboardingStore.recordApplied({
            ...record,
            nativeId: existing.nativeId,
            newIdentity: false,
          })

          return "linked" as const
        })

      const inTransaction = (row: StoredImportRow) =>
        Option.isSome(databaseOption)
          ? databaseOption.value.withTransaction(applyOnce(row), "onboarding.import_row.apply")
          : applyOnce(row)

      // A concurrent import may create the source record first, which the map or the owner refuses. The
      // rolled-back attempt is rerun once, and the rerun links to the record that won.
      const applyRow = (row: StoredImportRow) =>
        inTransaction(row).pipe(
          Effect.retry({
            times: 1,
            while: (error) =>
              error instanceof SourceIdentityAlreadyMapped ||
              error instanceof ProductAlreadyExists ||
              error instanceof PartyPrimaryAddressExists ||
              error instanceof PartyTermAlreadyAssigned ||
              error instanceof PaymentTermAlreadyExists ||
              error instanceof OpeningItemAlreadyLoaded ||
              error instanceof OpeningStockAlreadyLoaded,
          }),
          Effect.catchTag("SourceIdentityAlreadyMapped", () =>
            Effect.fail(
              new SourceRecordMappedConcurrently({ tenantId, batchId, rowNumber: row.rowNumber }),
            ),
          ),
        )

      const tally = { created: 0, linked: 0, changed: 0 }

      for (const row of pending) tally[yield* applyRow(row)]++

      yield* onboardingStore.completeBatch(tenantId, batchId)

      return {
        summary: yield* summarize(yield* onboardingStore.getBatch(tenantId, batchId)),
        ...tally,
      } satisfies ApplyImportResult
    })

    return { stage, getBatch, listRows, rehearse, apply } satisfies OnboardingService
  })
