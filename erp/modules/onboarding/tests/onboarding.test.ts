import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpApiTest from "effect/http-api/HttpApiTest"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"

import { DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import {
  ApiConflict,
  BearerAuth,
  CurrentPrincipal,
  moduleApi,
} from "../../../../framework/modules/http/mod.ts"
import {
  AuthorizationDenied,
  type CapabilityType,
  makeAuthorizationTestLayer,
} from "../../../../framework/modules/authorization/mod.ts"
import { AuthService, type AuthServiceContract } from "../../../../framework/modules/auth/mod.ts"
import { validateModuleRegistry } from "../../../../framework/modules/module/mod.ts"
import { AccountingModule } from "../../accounting/mod.ts"
import {
  BillingModule,
  BillingOpeningService,
  type BillingOpeningServiceContract,
} from "../../billing/mod.ts"
import {
  makePartyContactsTestLayer,
  makePartyTestLayer,
  PartyCapabilities,
  PartyModule,
  PartyService,
  type PartyServiceContract,
} from "../../party/mod.ts"
import {
  InventoryCapabilities,
  InventoryModule,
  StockKeepingService,
  type StockKeepingServiceContract,
} from "../../inventory/mod.ts"
import {
  makeProductTestLayer,
  ProductCapabilities,
  ProductModule,
  ProductService,
} from "../../product/mod.ts"
import {
  SalesDocumentService,
  type SalesDocumentServiceContract,
  SalesModule,
} from "../../sales/mod.ts"
import {
  SettlementModule,
  SettlementService,
  type SettlementServiceContract,
} from "../../settlement/mod.ts"
import { unusedService } from "../../../../tests/support/unused-service.ts"
import { partial } from "../../../../tests/support/partial.ts"
import {
  ImportBatchHasBlockingErrors,
  ImportBatchNotFound,
  ImportBatchNotRehearsed,
  ImportFileInvalid,
  makeOnboardingTestLayer,
  OnboardingCapabilities,
  OnboardingModule,
  OnboardingService,
  AddressMappingRevision,
  PartyMappingRevision,
  PartyTermMappingRevision,
  PaymentTermMappingRevision,
  PriceMappingRevision,
  ProductMappingRevision,
  UnsupportedMappingRevision,
} from "../mod.ts"
import { OnboardingHttpGroup, OnboardingHttpHandlers } from "../http.ts"
import { XlsxReaderLive } from "../../../runtime/spreadsheet/xlsx-reader.ts"
import { textCell, textRows, workbook } from "../../../../tests/support/xlsx.ts"

const principal = { userAccountId: "onboarding-user", sessionId: "onboarding-session" }
const tenantId = "018f2000-0000-7000-8000-0000000000bb"
const otherTenantId = "018f2000-0000-7000-8000-0000000000cc"

const grants = (capabilities: ReadonlyArray<CapabilityType>) =>
  capabilities.map((capability) => ({
    userAccountId: principal.userAccountId,
    tenantId,
    capability,
  }))

const allGrants = grants([
  ...Object.values(OnboardingCapabilities),
  PartyCapabilities.partyCreate,
  PartyCapabilities.partyRoleAssign,
  PartyCapabilities.partyRead,
  ProductCapabilities.productRead,
  ProductCapabilities.productCreate,
  InventoryCapabilities.itemCreate,
])

const layerWith = (
  granted: ReturnType<typeof grants>,
  decorate: (real: PartyServiceContract) => PartyServiceContract = (real) => real,
) => {
  const authorization = makeAuthorizationTestLayer(granted)
  const party = makePartyTestLayer().pipe(Layer.provide(authorization))

  const decorated = Layer.effect(
    PartyService,
    Effect.gen(function* () {
      return decorate(yield* PartyService)
    }),
  ).pipe(Layer.provide(party))

  const products = makeProductTestLayer().pipe(Layer.provide(authorization))

  // Registration itself is Inventory's; the PostgreSQL test runs the real service.
  const stock = Layer.succeed(
    StockKeepingService,
    partial<StockKeepingServiceContract>()({
      registerProductItem: (
        input: Parameters<StockKeepingServiceContract["registerProductItem"]>[0],
      ) =>
        Effect.succeed({
          id: input.productId,
          tenantId: input.tenantId,
          sku: "SKU",
          name: "Item",
          unitOfMeasure: "EA",
        }),
    }),
  )

  // Prices run against the real service in the PostgreSQL test.
  const sales = Layer.succeed(
    SalesDocumentService,
    unusedService<SalesDocumentServiceContract>("sales"),
  )

  const contacts = makePartyContactsTestLayer().pipe(Layer.provide(authorization))

  const settlement = Layer.succeed(
    SettlementService,
    unusedService<SettlementServiceContract>("settlement"),
  )

  const opening = Layer.succeed(
    BillingOpeningService,
    unusedService<BillingOpeningServiceContract>("opening"),
  )

  return makeOnboardingTestLayer().pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        decorated,
        products,
        stock,
        sales,
        contacts,
        settlement,
        opening,
        authorization,
        XlsxReaderLive,
      ),
    ),
  )
}

// A new layer per test: the default memo map would otherwise share one store across tests.
const granted = () => layerWith(allGrants)

const stageInput = (
  csv: string,
  overrides: { sourceInstance?: string; sourceVersion?: string; mappingRevision?: string } = {},
) => ({
  principal,
  tenantId,
  sourceInstance: "accurate-prod",
  objectKind: "party" as const,
  mappingRevision: PartyMappingRevision,
  csv,
  ...overrides,
})

const header = "source_id,kind,name,role"

const file = (...lines: ReadonlyArray<string>) => [header, ...lines].join("\n")

const threeParties = file(
  "C-1,organization,PT Maju Jaya,customer",
  'C-2,organization,"Toko ""Sumber"", Rejeki",supplier',
  "C-3,person,Budi Santoso,",
)

const ref = { principal, tenantId, today: "2026-12-23" }

const parties = Effect.gen(function* () {
  const party = yield* PartyService

  return yield* party.list({ principal, tenantId })
})

describe("onboarding module", () => {
  it("declares a valid manifest", () => {
    // The dependencies of Inventory are left out here; the architecture test reads the whole registry.
    assert.deepStrictEqual(
      validateModuleRegistry([
        AccountingModule,
        BillingModule,
        InventoryModule,
        PartyModule,
        ProductModule,
        SalesModule,
        SettlementModule,
        OnboardingModule,
      ]).filter((problem) => problem.startsWith("onboarding")),
      [],
    )
  })

  // The reader runs in a child process, which needs the real clock.
  describe("XLSX files", () => {
    const stageXlsx = (sheet: string) =>
      Effect.gen(function* () {
        const { csv: _, ...input } = stageInput("")

        return yield* (yield* OnboardingService).stage({
          ...input,
          xlsx: Buffer.from(workbook(sheet)).toString("base64"),
        })
      })

    it.live("links a record imported from CSV when the same record comes as XLSX", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService

        const applied = (staged: {
          readonly summary: { readonly batch: { readonly id: string } }
        }) =>
          Effect.gen(function* () {
            const batchId = staged.summary.batch.id
            yield* onboarding.rehearse({ ...ref, batchId })

            return yield* onboarding.apply({ ...ref, batchId })
          })

        const sheet = textRows(
          ["source_id", "kind", "name", "role"],
          ["C-1", "organization", "PT Maju, Tbk", "customer"],
        )

        const csv = yield* onboarding.stage(
          stageInput(file('C-1,organization,"PT Maju, Tbk",customer')),
        )

        assert.strictEqual((yield* applied(csv)).created, 1)

        const xlsx = yield* stageXlsx(sheet)
        const linked = yield* applied(xlsx)

        assert.deepStrictEqual([linked.created, linked.linked, linked.changed], [0, 1, 0])
        assert.isTrue((yield* stageXlsx(sheet)).alreadyStaged)
      }).pipe(Effect.provide(granted())),
    )

    it.live("reports a cell that is not text only in a column the import reads", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const date = (address: string) => `<c r="${address}" s="1"><v>46000</v></c>`

        const row = (number: number, id: string) =>
          `<row r="${number}">${id}${textCell(`B${number}`, "person")}${textCell(`C${number}`, "Budi")}${date(`D${number}`)}</row>`

        const header = ["source_id", "kind", "name", "joined"]
          .map((name, column) => textCell(`${"ABCD".charAt(column)}1`, name))
          .join("")

        const { summary } = yield* stageXlsx(
          `<row r="1">${header}</row>${row(2, textCell("A2", "C-1"))}${row(3, date("A3"))}`,
        )

        assert.deepStrictEqual([summary.pending, summary.invalid], [1, 1])

        const rows = yield* onboarding.listRows({
          ...ref,
          batchId: summary.batch.id,
          status: "invalid",
        })

        assert.deepStrictEqual(
          rows.map((invalid) => [
            invalid.rowNumber,
            invalid.errors.map(({ field, code }) => [field, code]),
          ]),
          [[2, [["source_id", "cell_not_text"]]]],
        )
      }).pipe(Effect.provide(granted())),
    )

    it.live("refuses an unreadable workbook, and a request with both files or none", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const { csv, ...input } = stageInput(threeParties)
        const xlsx = Buffer.from("not a workbook").toString("base64")

        const unreadable = yield* Effect.flip(onboarding.stage({ ...input, xlsx }))

        assert.instanceOf(unreadable, ImportFileInvalid)
        assert.strictEqual(unreadable.reason, "unreadable_xlsx")

        for (const ambiguous of [input, { ...input, csv, xlsx }]) {
          assert.strictEqual((yield* Effect.flip(onboarding.stage(ambiguous)))._tag, "SchemaError")
        }
      }).pipe(Effect.provide(granted())),
    )
  })

  describe("staging", () => {
    it.effect("records the file identity and parses every row without a business effect", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService

        const staged = yield* onboarding.stage(
          stageInput(threeParties, { sourceVersion: "2026.1" }),
        )

        assert.isFalse(staged.alreadyStaged)
        assert.strictEqual(staged.summary.batch.status, "staged")
        assert.strictEqual(staged.summary.batch.sourceInstance, "accurate-prod")
        assert.strictEqual(staged.summary.batch.sourceVersion, "2026.1")
        assert.strictEqual(staged.summary.batch.mappingRevision, PartyMappingRevision)
        assert.strictEqual(staged.summary.batch.uploadedBy, principal.userAccountId)
        assert.match(staged.summary.batch.fileChecksum, /^[0-9a-f]{64}$/)
        assert.deepStrictEqual(
          [staged.summary.pending, staged.summary.invalid, staged.summary.applied],
          [3, 0, 0],
        )
        assert.lengthOf(yield* parties, 0)
      }).pipe(Effect.provide(granted())),
    )

    it.effect("stores the same file once and treats a changed file as a new batch", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const first = yield* onboarding.stage(stageInput(threeParties))
        const again = yield* onboarding.stage(stageInput(threeParties))

        const otherInstance = yield* onboarding.stage(
          stageInput(threeParties, { sourceInstance: "accurate-test" }),
        )

        const edited = yield* onboarding.stage(stageInput(`${threeParties}\nC-4,person,Siti,`))

        assert.isTrue(again.alreadyStaged)
        assert.strictEqual(again.summary.batch.id, first.summary.batch.id)
        assert.notStrictEqual(otherInstance.summary.batch.id, first.summary.batch.id)
        assert.notStrictEqual(edited.summary.batch.id, first.summary.batch.id)
        assert.notStrictEqual(edited.summary.batch.fileChecksum, first.summary.batch.fileChecksum)
      }).pipe(Effect.provide(granted())),
    )

    it.effect("reports per-record errors by row without echoing source values", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService

        const staged = yield* onboarding.stage(
          stageInput(
            file(
              "C-1,organization,PT Maju Jaya,customer",
              ",organization,No Id,",
              "C-3,company,Wrong Kind,",
              "C-4,person,   ,",
              "C-5,person,Bad Role,boss",
              "C-6,person,Dup One,",
              "C-6,person,Dup Two,",
              "C-8,person",
            ),
          ),
        )

        assert.deepStrictEqual([staged.summary.pending, staged.summary.invalid], [1, 7])

        const rows = yield* onboarding.listRows({
          ...ref,
          batchId: staged.summary.batch.id,
          status: "invalid",
        })

        assert.deepStrictEqual(
          rows.map((row) => [row.rowNumber, row.errors.map((error) => error.code)]),
          [
            [2, ["source_id_missing"]],
            [3, ["kind_invalid"]],
            [4, ["name_blank"]],
            [5, ["role_invalid"]],
            [6, ["source_id_duplicate"]],
            [7, ["source_id_duplicate"]],
            [8, ["row_malformed"]],
          ],
        )

        const page = yield* onboarding.listRows({
          ...ref,
          batchId: staged.summary.batch.id,
          status: "invalid",
          afterRowNumber: 5,
          limit: 2,
        })

        assert.deepStrictEqual(
          page.map((row) => row.rowNumber),
          [6, 7],
        )

        const leaked = JSON.stringify(rows)

        for (const value of ["Wrong Kind", "Bad Role", "boss", "Dup One", "C-3", "C-6", "C-8"]) {
          assert.notInclude(leaked, value)
        }
      }).pipe(Effect.provide(granted())),
    )

    it.effect("fails the whole file for damage the operator must fix first", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const reason = (csv: string) => Effect.flip(onboarding.stage(stageInput(csv)))

        const empty = yield* reason("")
        const headerOnly = yield* reason(header)
        const missing = yield* reason("source_id,name\nC-1,Budi")
        const malformed = yield* reason('source_id,kind,name\nC-1,person,"Budi')

        const unsupported = yield* Effect.flip(
          onboarding.stage(stageInput(threeParties, { mappingRevision: "party-csv-v0" })),
        )

        assert.instanceOf(empty, ImportFileInvalid)
        assert.instanceOf(headerOnly, ImportFileInvalid)
        assert.instanceOf(missing, ImportFileInvalid)
        assert.instanceOf(malformed, ImportFileInvalid)

        assert.deepStrictEqual(
          [empty.reason, headerOnly.reason, missing.reason, malformed.reason],
          ["empty", "empty", "missing_column", "malformed_csv"],
        )
        assert.strictEqual(missing.column, "kind")
        assert.instanceOf(unsupported, UnsupportedMappingRevision)
      }).pipe(Effect.provide(granted())),
    )
  })

  describe("products", () => {
    const productFile = (...lines: ReadonlyArray<string>) =>
      ["source_id,code,name,type,category,unit_of_measure,tracking", ...lines].join("\n")

    const stageProducts = (...lines: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService

        const staged = yield* onboarding.stage({
          ...stageInput(productFile(...lines)),
          objectKind: "product",
          mappingRevision: ProductMappingRevision,
        })

        return staged.summary
      })

    it.effect("reports each unusable value on its row without echoing it", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService

        const { batch } = yield* stageProducts(
          "P-1,paint-1,Paint,stockable,,,",
          "P-2,,No Code,service,,,",
          `P-3,${"X".repeat(65)},Long Code,service,,,`,
          "P-4,B-4,,gadget,,,",
          "P-5,B-5,Bad Unit,service,,5kg,",
          "P-6,B-6,Bad Tracking,stockable,,,batch",
          "P-7,B-7,Tracked Service,service,,,lot",
          "P-8,dup,First,service,,,",
          "P-9,DUP,Second,service,,,",
          `P-10,B-10,${"N".repeat(257)},service,${"C".repeat(257)},,`,
        )

        const rows = yield* onboarding.listRows({ ...ref, batchId: batch.id, status: "invalid" })

        assert.deepStrictEqual(
          rows.map((row) => [row.rowNumber, row.errors.map((error) => error.code)]),
          [
            [2, ["code_blank"]],
            [3, ["code_too_long"]],
            [4, ["name_blank", "type_invalid"]],
            [5, ["unit_invalid"]],
            [6, ["tracking_invalid"]],
            [7, ["tracking_invalid"]],
            [8, ["code_duplicate"]],
            [9, ["code_duplicate"]],
            [10, ["text_too_long", "text_too_long"]],
          ],
        )

        for (const value of ["Long Code", "gadget", "5kg", "batch", "DUP", "B-5"]) {
          assert.notInclude(JSON.stringify(rows), value)
        }
      }).pipe(Effect.provide(granted())),
    )

    it.effect("blocks a code the catalog already has, in the simulation and when applying", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const products = yield* ProductService

        const addByHand = (code: string) =>
          products.createProduct({ ...ref, code, name: "By hand", type: "service" })

        yield* addByHand("TAKEN")

        const { batch: blocked } = yield* stageProducts(
          "P-1,taken,Import,service,,,",
          "P-2,FREE,Import,service,,,",
        )

        const rehearsed = yield* onboarding.rehearse({ ...ref, batchId: blocked.id })

        assert.strictEqual(rehearsed.batch.rehearsal?.accepted, 1)
        assert.strictEqual(rehearsed.batch.rehearsal?.blocking, 1)
        assert.deepStrictEqual(rehearsed.batch.rehearsal?.errors, [
          { code: "code_taken", count: 1 },
        ])
        assert.instanceOf(
          yield* Effect.flip(onboarding.apply({ ...ref, batchId: blocked.id })),
          ImportBatchHasBlockingErrors,
        )

        // A code taken after the simulation stops the apply, which names the row and creates nothing.
        const { batch: raced } = yield* stageProducts(
          "P-0,EARLY,Import,service,,,",
          "P-3,LATE,Import,service,,,",
        )

        yield* onboarding.rehearse({ ...ref, batchId: raced.id })
        yield* addByHand("LATE")

        assert.instanceOf(
          yield* Effect.flip(onboarding.apply({ ...ref, batchId: raced.id })),
          ImportBatchHasBlockingErrors,
        )
        assert.deepStrictEqual(
          (yield* onboarding.listRows({ ...ref, batchId: raced.id, status: "invalid" })).map(
            (row) => [row.rowNumber, row.errors.map((error) => error.code)],
          ),
          [[2, ["code_taken"]]],
        )
        assert.notInclude(
          (yield* products.listProducts(ref)).map((product) => product.code),
          "EARLY",
        )

        const again = yield* onboarding.rehearse({ ...ref, batchId: raced.id })

        assert.deepStrictEqual(again.batch.rehearsal?.errors, [{ code: "code_taken", count: 1 }])
      }).pipe(Effect.provide(granted())),
    )

    it.effect("refuses a mapping revision of another object kind", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService

        const mismatch = yield* Effect.flip(
          onboarding.stage({ ...stageInput(threeParties), objectKind: "product" }),
        )

        assert.instanceOf(mismatch, UnsupportedMappingRevision)
      }).pipe(Effect.provide(granted())),
    )
  })

  describe("prices", () => {
    it.effect("reports each unusable value on its row and refuses to guess separators", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService

        const { summary } = yield* onboarding.stage({
          ...stageInput(
            [
              "source_id,price_list,product_code,unit_price,effective_from",
              "H-1,Retail,paint-1,1500,",
              "H-2,Retail,A-2,1500.50,2027-01-01",
              "H-3,,A-3,10,",
              "H-4,Retail,,10,",
              "H-5,Retail,A-5,1.500,",
              'H-6,Retail,A-6,"1500,50",',
              "H-7,Retail,A-7,-5,",
              "H-8,Retail,A-8,,",
              "H-9,Retail,A-9,10,01/02/2027",
              "H-10,Retail,dup,10,",
              "H-11,Retail,DUP,11,2027-01-01",
              "H-12,Grosir,DUP,12,",
              `H-13,${"L".repeat(257)},A-13,10,`,
            ].join("\n"),
          ),
          objectKind: "price",
          mappingRevision: PriceMappingRevision,
        })

        assert.strictEqual(summary.pending, 3)

        const rows = yield* onboarding.listRows({
          ...ref,
          batchId: summary.batch.id,
          status: "invalid",
        })

        assert.deepStrictEqual(
          rows.map((row) => [row.rowNumber, row.errors.map((error) => error.code)]),
          [
            [3, ["price_list_blank"]],
            [4, ["code_blank"]],
            [5, ["price_invalid"]],
            [6, ["price_invalid"]],
            [7, ["price_invalid"]],
            [8, ["price_invalid"]],
            [9, ["date_invalid"]],
            [10, ["price_duplicate"]],
            [11, ["price_duplicate"]],
            [13, ["text_too_long"]],
          ],
        )
      }).pipe(Effect.provide(granted())),
    )
  })

  describe("addresses and payment terms", () => {
    const invalidRows = (
      objectKind: "address" | "payment_term" | "party_term",
      mappingRevision: string,
      lines: ReadonlyArray<string>,
    ) =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService

        const { summary } = yield* onboarding.stage({
          ...stageInput(lines.join("\n")),
          objectKind,
          mappingRevision,
        })

        const rows = yield* onboarding.listRows({
          ...ref,
          batchId: summary.batch.id,
          status: "invalid",
        })

        return rows.map((row) => [row.rowNumber, row.errors.map((error) => error.code)])
      })

    it.effect("reports each unusable address, and two primary ones for a purpose", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* invalidRows("address", AddressMappingRevision, [
            "source_id,party_source_id,purpose,line1,line2,city,postal_code,country_code,primary",
            "A-1,C-1,Billing,Jl. Satu 1,,Jakarta,10110,id,",
            "A-2,C-1,billing,Jl. Dua 2,,Jakarta,,ID,no",
            "A-3,C-1,shipping,Jl. Tiga 3,,Jakarta,,ID,yes",
            "A-4,,office,,,,,Indonesia,maybe",
            `A-5,C-2,billing,Jl. Lima 5,${"L".repeat(257)},Bogor,,ID,`,
            "A-6,C-3,billing,Jl. Enam 6,,Depok,,ID,",
            "A-7,C-3,BILLING,Jl. Tujuh 7,,Depok,,ID,YES",
          ]),
          [
            [
              4,
              [
                "text_blank",
                "purpose_invalid",
                "text_blank",
                "text_blank",
                "country_invalid",
                "primary_invalid",
              ],
            ],
            [5, ["text_too_long"]],
            [6, ["address_duplicate"]],
            [7, ["address_duplicate"]],
          ],
        )
      }).pipe(Effect.provide(granted())),
    )

    it.effect("reports each unusable payment term and assignment", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* invalidRows("payment_term", PaymentTermMappingRevision, [
            "source_id,code,name,net_days",
            "T-1,net30,30 hari,030",
            "T-2,,,30",
            "T-3,X,Long,3651",
            "T-4,Y,Half,7.5",
            "T-5,cod,Tunai,0",
            "T-6,COD,Tunai,0",
          ]),
          [
            [2, ["code_blank", "text_blank"]],
            [3, ["days_invalid"]],
            [4, ["days_invalid"]],
            [5, ["code_duplicate"]],
            [6, ["code_duplicate"]],
          ],
        )
        assert.deepStrictEqual(
          yield* invalidRows("party_term", PartyTermMappingRevision, [
            "source_id,party_source_id,side,payment_term",
            "PT-1,C-1,receivable,NET30",
            "PT-2,C-1,payable,NET30",
            "PT-3,,customer,",
            "PT-4,C-2,receivable,NET30",
            "PT-5,C-2,Receivable,COD",
          ]),
          [
            [3, ["text_blank", "side_invalid", "code_blank"]],
            [4, ["term_duplicate"]],
            [5, ["term_duplicate"]],
          ],
        )
      }).pipe(Effect.provide(granted())),
    )
  })

  describe("rehearsal and apply", () => {
    it.effect("a rehearsal saves a preview and creates nothing", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const staged = yield* onboarding.stage(stageInput(threeParties))
        const batchId = staged.summary.batch.id
        const rehearsed = yield* onboarding.rehearse({ ...ref, batchId })

        assert.strictEqual(rehearsed.batch.status, "rehearsed")
        assert.strictEqual(rehearsed.batch.rehearsal?.accepted, 3)
        assert.strictEqual(rehearsed.batch.rehearsal?.blocking, 0)
        assert.lengthOf(yield* parties, 0)

        const again = yield* onboarding.rehearse({ ...ref, batchId })

        assert.deepStrictEqual(again.batch.rehearsal?.errors, [])
        assert.lengthOf(yield* parties, 0)
      }).pipe(Effect.provide(granted())),
    )

    it.effect("apply needs a rehearsal and no blocking errors", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const clean = yield* onboarding.stage(stageInput(threeParties))

        const bad = yield* onboarding.stage(
          stageInput(file("C-1,organization,Ok,", "C-2,galaxy,Bad,")),
        )

        const notRehearsed = yield* Effect.flip(
          onboarding.apply({ ...ref, batchId: clean.summary.batch.id }),
        )

        yield* onboarding.rehearse({ ...ref, batchId: bad.summary.batch.id })

        const blocked = yield* Effect.flip(
          onboarding.apply({ ...ref, batchId: bad.summary.batch.id }),
        )

        assert.instanceOf(notRehearsed, ImportBatchNotRehearsed)
        assert.instanceOf(blocked, ImportBatchHasBlockingErrors)
        assert.strictEqual(blocked.invalidRows, 1)
        assert.lengthOf(yield* parties, 0)
      }).pipe(Effect.provide(granted())),
    )

    it.effect("creates each record once through the owner and maps its source identity", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const party = yield* PartyService
        const staged = yield* onboarding.stage(stageInput(threeParties))
        const batchId = staged.summary.batch.id

        yield* onboarding.rehearse({ ...ref, batchId })

        const applied = yield* onboarding.apply({ ...ref, batchId })

        assert.deepStrictEqual([applied.created, applied.linked, applied.changed], [3, 0, 0])
        assert.strictEqual(applied.summary.batch.status, "applied")

        const created = yield* parties

        assert.deepStrictEqual(created.map((entry) => entry.party.name).toSorted(), [
          "Budi Santoso",
          "PT Maju Jaya",
          'Toko "Sumber", Rejeki',
        ])

        const rows = yield* onboarding.listRows({ ...ref, batchId })
        const first = rows.find((row) => row.sourceId === "C-1")!
        const detail = yield* party.getDetail({ ...ref, partyId: first.nativeId! })

        assert.deepStrictEqual(detail.roles, ["customer"])

        // Applying again, or staging and applying the same file again, creates nothing more.
        const repeat = yield* onboarding.apply({ ...ref, batchId })

        assert.deepStrictEqual([repeat.created, repeat.linked, repeat.changed], [0, 0, 0])
        assert.lengthOf(yield* parties, 3)
      }).pipe(Effect.provide(granted())),
    )

    it.effect("a later file links unchanged records and reports changed ones without writing", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const first = yield* onboarding.stage(stageInput(threeParties))

        yield* onboarding.rehearse({ ...ref, batchId: first.summary.batch.id })
        yield* onboarding.apply({ ...ref, batchId: first.summary.batch.id })

        const second = yield* onboarding.stage(
          stageInput(
            file(
              "C-1,organization,PT Maju Jaya,customer",
              "C-2,organization,Renamed Elsewhere,supplier",
              "C-9,person,New Person,",
            ),
          ),
        )

        const preview = yield* onboarding.rehearse({ ...ref, batchId: second.summary.batch.id })

        assert.deepStrictEqual(
          [
            preview.batch.rehearsal?.accepted,
            preview.batch.rehearsal?.alreadyMapped,
            preview.batch.rehearsal?.blocking,
          ],
          [1, 1, 1],
        )
        assert.deepStrictEqual(preview.batch.rehearsal?.errors, [
          { code: "source_record_changed", count: 1 },
        ])
        assert.lengthOf(yield* parties, 3)

        const blocked = yield* Effect.flip(
          onboarding.apply({ ...ref, batchId: second.summary.batch.id }),
        )

        assert.instanceOf(blocked, ImportBatchHasBlockingErrors)
      }).pipe(Effect.provide(granted())),
    )

    it.effect("a source instance is its own identity namespace", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService

        for (const sourceInstance of ["accurate-prod", "zahir-prod"]) {
          const staged = yield* onboarding.stage(stageInput(threeParties, { sourceInstance }))
          yield* onboarding.rehearse({ ...ref, batchId: staged.summary.batch.id })
          yield* onboarding.apply({ ...ref, batchId: staged.summary.batch.id })
        }

        assert.lengthOf(yield* parties, 6)
      }).pipe(Effect.provide(granted())),
    )

    it.effect("resumes after an interruption without repeating a committed effect", () => {
      let creates = 0

      const interrupted = layerWith(allGrants, (real) => ({
        ...real,
        create: (input) =>
          ++creates === 2
            ? Effect.fail(
                new DatabaseFailure({ operation: "party.create", cause: "connection lost" }),
              )
            : real.create(input),
      }))

      return Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const staged = yield* onboarding.stage(stageInput(threeParties))
        const batchId = staged.summary.batch.id

        yield* onboarding.rehearse({ ...ref, batchId })

        const failure = yield* Effect.flip(onboarding.apply({ ...ref, batchId }))

        assert.instanceOf(failure, DatabaseFailure)

        const midway = yield* onboarding.getBatch({ ...ref, batchId })

        assert.deepStrictEqual(
          [midway.applied, midway.pending, midway.batch.status],
          [1, 2, "rehearsed"],
        )
        assert.lengthOf(yield* parties, 1)

        const resumed = yield* onboarding.apply({ ...ref, batchId })

        assert.strictEqual(resumed.created, 2)
        assert.strictEqual(resumed.summary.batch.status, "applied")
        assert.lengthOf(yield* parties, 3)
      }).pipe(Effect.provide(interrupted))
    })
  })

  describe("authorization", () => {
    it.effect("denies every operation without its grant", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const batchId = "018f2000-0000-7000-8000-0000000000dd"

        const denied = yield* Effect.all([
          Effect.flip(onboarding.stage(stageInput(threeParties))),
          Effect.flip(onboarding.getBatch({ ...ref, batchId })),
          Effect.flip(onboarding.listRows({ ...ref, batchId })),
          Effect.flip(onboarding.rehearse({ ...ref, batchId })),
          Effect.flip(onboarding.apply({ ...ref, batchId })),
        ])

        for (const error of denied) assert.instanceOf(error, AuthorizationDenied)
      }).pipe(Effect.provide(layerWith([]))),
    )

    it.effect("apply runs under the operator's own owner grants", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const staged = yield* onboarding.stage(stageInput(threeParties))
        const batchId = staged.summary.batch.id

        yield* onboarding.rehearse({ ...ref, batchId })

        const denied = yield* Effect.flip(onboarding.apply({ ...ref, batchId }))

        assert.instanceOf(denied, AuthorizationDenied)
        assert.lengthOf(yield* parties, 0)
      }).pipe(
        Effect.provide(
          layerWith(
            grants([...Object.values(OnboardingCapabilities), PartyCapabilities.partyRead]),
          ),
        ),
      ),
    )

    it.effect("keeps batches inside their tenant", () =>
      Effect.gen(function* () {
        const onboarding = yield* OnboardingService
        const staged = yield* onboarding.stage(stageInput(threeParties))

        const outsider = yield* Effect.flip(
          onboarding.getBatch({
            principal,
            tenantId: otherTenantId,
            batchId: staged.summary.batch.id,
          }),
        )

        assert.instanceOf(outsider, AuthorizationDenied)

        const grantedElsewhere = yield* Effect.flip(
          onboarding.getBatch({
            principal,
            tenantId,
            batchId: "018f2000-0000-7000-8000-0000000000ee",
          }),
        )

        assert.instanceOf(grantedElsewhere, ImportBatchNotFound)
      }).pipe(Effect.provide(granted())),
    )
  })
})

const TestHttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

it.layer(TestHttpServices)("onboarding HTTP endpoints", (it) => {
  it.effect("stages, rehearses, and applies through the bearer-protected routes", () =>
    Effect.gen(function* () {
      const bearer = Layer.succeed(BearerAuth, {
        bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
      })

      const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
        next(HttpClientRequest.bearerToken(request, "onboarding-token")),
      )

      const auth = Layer.succeed(
        AuthService,
        partial<AuthServiceContract>()({
          currentTenantDate: () => Effect.succeed("2026-12-23"),
        }),
      )

      const handlers = OnboardingHttpHandlers.pipe(
        Layer.provide(Layer.mergeAll(bearer, auth, granted())),
      )

      const client = yield* HttpApiTest.groups(moduleApi(OnboardingHttpGroup), ["Onboarding"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      const headers = { "x-tenant-id": tenantId }

      const payload = (csv: string) => ({
        sourceInstance: "accurate-prod",
        objectKind: "party" as const,
        mappingRevision: PartyMappingRevision,
        csv,
      })

      const staged = yield* client.Onboarding.stageImport({
        headers,
        payload: payload(file("C-1,organization,PT Maju Jaya,customer", "C-2,person, ,")),
      })

      const params = { id: staged.summary.batch.id }

      assert.deepStrictEqual([staged.summary.pending, staged.summary.invalid], [1, 1])

      const invalid = yield* client.Onboarding.listImportRows({
        headers,
        params,
        query: { status: "invalid" },
      })

      assert.deepStrictEqual(
        invalid[0]?.errors.map((error) => error.code),
        ["name_blank"],
      )

      const notRehearsed = yield* Effect.flip(client.Onboarding.applyImport({ headers, params }))

      assert.instanceOf(notRehearsed, ApiConflict)
      assert.strictEqual(notRehearsed.code, "ImportBatchNotRehearsed")

      const rejected = yield* Effect.flip(
        client.Onboarding.stageImport({ headers, payload: payload("") }),
      )

      assert.instanceOf(rejected, ApiConflict)
      assert.strictEqual(rejected.code, "ImportFileInvalid")

      const clean = yield* client.Onboarding.stageImport({
        headers,
        payload: payload(file("C-1,organization,PT Maju Jaya,customer")),
      })

      const cleanParams = { id: clean.summary.batch.id }
      const rehearsed = yield* client.Onboarding.rehearseImport({ headers, params: cleanParams })

      assert.strictEqual(rehearsed.batch.status, "rehearsed")

      const applied = yield* client.Onboarding.applyImport({ headers, params: cleanParams })

      assert.strictEqual(applied.created, 1)
      assert.strictEqual(
        (yield* client.Onboarding.getImport({ headers, params: cleanParams })).batch.status,
        "applied",
      )
    }),
  )
})
