import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { Database, parseCsv, SpreadsheetReader } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { StockKeepingService } from "../../inventory/mod.ts"
import { PartyService } from "../../party/mod.ts"
import { ProductService } from "../../product/mod.ts"
import { SalesDocumentService } from "../../sales/mod.ts"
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
import { applyPartyRow, PartyLayout, PartyMappingRevision, PartyRowFields } from "./party-import.ts"
import {
  PriceLayout,
  PriceMappingRevision,
  PriceRowFields,
  type ResolvedPrice,
  resolvePriceRows,
} from "./price-import.ts"
import {
  applyProductRow,
  productCodeTaken,
  ProductLayout,
  ProductMappingRevision,
  ProductRowFields,
} from "./product-import.ts"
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
])

/** Every layout has this column, so it tells the header apart. */
const namesSourceId = (names: ReadonlyArray<string>) =>
  names.some((name) => name.trim().toLowerCase() === "source_id")

/** The mapping revision that reads each object kind. */
const mappingRevisions = {
  party: PartyMappingRevision,
  product: ProductMappingRevision,
  price: PriceMappingRevision,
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

    /** Runs the owner commands that create one record, and returns its native id. */
    const createRecord = Effect.fn("OnboardingService.createRecord")(function* (
      { objectKind, tenantId }: ImportBatch,
      principal: Schema.Schema.Type<typeof ApplyImportInput>["principal"],
      today: string,
      row: StoredImportRow,
      prices: ReadonlyMap<number, ResolvedPrice>,
    ) {
      switch (objectKind) {
        case "party":
          return yield* applyPartyRow(
            party,
            principal,
            tenantId,
            yield* Schema.decodeUnknownEffect(PartyRowFields)(row.fields),
          )
        case "product":
          return yield* applyProductRow(
            products,
            stock,
            principal,
            tenantId,
            yield* Schema.decodeUnknownEffect(ProductRowFields)(row.fields),
          )
        case "price": {
          const price = prices.get(row.rowNumber)

          // Identities are never removed, so a row without one was resolved before this apply.
          if (price === undefined) return yield* Effect.die("the price row was not resolved")

          const started = yield* sales.setPrice({
            principal,
            tenantId,
            today,
            ...price,
            expectedPrice: null,
          })

          return started.id
        }
      }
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

    const resolvePrices = Effect.fn("OnboardingService.resolvePrices")(function* (
      { principal, tenantId, today }: Schema.Schema.Type<typeof RehearseImportInput>,
      rows: ReadonlyArray<StoredImportRow>,
    ) {
      const read = yield* Effect.forEach(rows, ({ rowNumber, fields }) =>
        Schema.decodeUnknownEffect(PriceRowFields)(fields).pipe(
          Effect.map((price) => ({ rowNumber, fields: price })),
        ),
      )

      return yield* resolvePriceRows(sales, products, { principal, tenantId, today }, read)
    })

    /** The new rows the owner would refuse, as far as its reads can tell. */
    const refusedByOwner = Effect.fn("OnboardingService.refusedByOwner")(function* (
      { objectKind }: ImportBatch,
      input: Schema.Schema.Type<typeof RehearseImportInput>,
      rows: ReadonlyArray<StoredImportRow>,
    ) {
      if (objectKind === "party") return []

      if (objectKind === "price") return (yield* resolvePrices(input, rows)).refused

      const { principal, tenantId } = input

      const coded = yield* Effect.forEach(rows, (row) =>
        Schema.decodeUnknownEffect(ProductRowFields)(row.fields).pipe(
          Effect.map(({ code }) => ({ rowNumber: row.rowNumber, code })),
        ),
      )

      const found = yield* products.findByCodes({
        principal,
        tenantId,
        codes: coded.map(({ code }) => code),
      })

      const taken = new Set(found.map(({ code }) => code))

      return coded.flatMap(({ rowNumber, code }) =>
        taken.has(code) ? [{ rowNumber, errors: [productCodeTaken] }] : [],
      )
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

      const refused = yield* refusedByOwner(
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
      const { principal, tenantId, batchId, today } = decoded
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

      const { resolved, refused } =
        batch.objectKind === "price"
          ? yield* resolvePrices(decoded, yield* withoutIdentity(batch, pending))
          : { resolved: new Map<number, ResolvedPrice>(), refused: [] }

      // Prices changed since the rehearsal: name the rows and create nothing.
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
            const nativeId = yield* createRecord(batch, principal, today, row, resolved)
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

      // A concurrent import may map the source record first. The rolled-back attempt is rerun once,
      // and the rerun links to the record that won.
      const applyRow = (row: StoredImportRow) =>
        inTransaction(row).pipe(
          Effect.retry({
            times: 1,
            while: (error) => error instanceof SourceIdentityAlreadyMapped,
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
