import * as Arr from "effect/Array"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { TrimmedText, Uuid } from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { DocumentList } from "../../../../framework/modules/list-filters/mod.ts"
import { JournalList } from "../../accounting/mod.ts"
import { BillListService, CreditNoteLists, InvoiceListService } from "../../billing/mod.ts"
import { type FoundSerials, StockKeepingService } from "../../inventory/mod.ts"
import { SupplierList } from "../../party/mod.ts"
import { PurchaseLists } from "../../procurement/mod.ts"
import { ProductList } from "../../product/mod.ts"
import { SalesLists } from "../../sales/mod.ts"
import { PaymentList } from "../../settlement/mod.ts"
import { type CommonFailure, DocumentsService, LookupCandidate, ObjectOrigin } from "./contract.ts"
import { type ObjectSource, ObjectSources } from "./objects.ts"

/** The most results of one list; the rest is in the list itself, with the same words. */
export const maxFoundPerList = 5

export const SearchInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Uuid,
  text: TrimmedText(64),
})

/** What a line of the search shows. A null field is unknown here or does not exist, never zero. */
export const SearchResult = Schema.Struct({
  id: Uuid,
  /** The number of a document, the code of a product, or a serial. Null on a draft and on a party. */
  number: Schema.NullOr(Schema.String),
  /** The name of a party or product, the item of a serial, or what a journal says. */
  name: Schema.NullOr(Schema.String),
  /** The other side of a document, or who a serial was delivered to, for a caller who may read it. */
  partyName: Schema.NullOr(Schema.String),
  state: Schema.NullOr(Schema.String),
  amount: Schema.NullOr(Schema.String),
  currency: Schema.NullOr(Schema.String),
  date: Schema.NullOr(Schema.String),
  /** Null for a thing of tumaata itself. */
  origin: Schema.NullOr(ObjectOrigin),
})

export type SearchResult = Schema.Schema.Type<typeof SearchResult>

export const Search = Schema.Struct({
  /** Only the lists that found something, in the order of the work. */
  found: Schema.Array(
    Schema.Struct({
      /**
       * The list to open for the rest, for example `sales.order`, or the kind of an extension, such as
       * `helpdesk.ticket`. `inventory.serial` has none: the units
       * are found by a part of their serial, and a longer part finds fewer.
       */
      list: Schema.String,
      results: Schema.Array(SearchResult),
      /** The list has more than these. */
      more: Schema.Boolean,
    }),
  ),
  /** Documents with exactly this number that are not above, of every legal entity the caller may read. */
  exact: Schema.Array(LookupCandidate),
})

export type Search = Schema.Schema.Type<typeof Search>

/** One question over every list, for the place that starts anything (ADR-0300). */
export interface DocumentSearch {
  readonly search: (
    input: Schema.Codec.Encoded<typeof SearchInput>,
  ) => Effect.Effect<Search, CommonFailure>
}

export const DocumentSearch = Context.Service<DocumentSearch>("tumaata/DocumentSearch")

/** A list that the search asks, and what a row of it says without any other module. */
interface Source<Row> {
  readonly name: string
  readonly list: DocumentList<Row, { readonly _tag: "CustomFieldFilterTooBroad" }>
  readonly show: (row: Row) => Partial<Omit<SearchResult, "id">>
}

const unknown = {
  number: null,
  name: null,
  partyName: null,
  state: null,
  amount: null,
  currency: null,
  date: null,
  origin: null,
}

/** Asks one list. A list the caller may not read finds nothing and says why. */
const asking =
  (input: Schema.Schema.Type<typeof SearchInput>) =>
  <Row extends { readonly id: string }>({ name, list, show }: Source<Row>) => {
    const { text, ...scope } = input

    return list.list({ ...scope, search: text, limit: maxFoundPerList }).pipe(
      Effect.map(({ documents, next }) => ({
        list: name,
        denial: undefined,
        more: next !== null,
        results: documents.map((row): SearchResult => ({ ...unknown, id: row.id, ...show(row) })),
      })),
      Effect.catchTag("AuthorizationDenied", (denial: AuthorizationDenied) =>
        Effect.succeed({ list: name, denial, more: false, results: [] }),
      ),
      // Neither can happen to a question without conditions.
      Effect.catchTags({
        ListConditionRefused: Effect.die,
        CustomFieldFilterTooBroad: Effect.die,
      }),
    )
  }

/** Asks the source of an extension, like a list (ADR-0314). */
const askSource = (
  { principal, tenantId, legalEntityId, text }: Schema.Schema.Type<typeof SearchInput>,
  { type, search }: ObjectSource,
) =>
  search === undefined
    ? Effect.succeed([])
    : search({ principal, tenantId, legalEntityId }, { text, limit: maxFoundPerList + 1 }).pipe(
        Effect.map((entries) => [
          {
            list: type,
            more: entries.length > maxFoundPerList,
            results: entries
              .slice(0, maxFoundPerList)
              .map(({ id, number, name, state, date, origin = null }): SearchResult => ({
                ...unknown,
                id,
                number,
                name,
                state,
                date,
                origin,
              })),
          },
        ]),
        Effect.catchTag("AuthorizationDenied", () => Effect.succeed([])),
      )

/** The most references that one question takes. */
const maxReferences = 100

/** Not a list to open: units are found by their number only. */
const serialList = "inventory.serial"

const noSerials: FoundSerials = { units: [], more: false }

const numbered = ({ number }: { readonly number: string | null }) => ({ number })
const named = ({ name }: { readonly name: string }) => ({ name })

export const DocumentSearchLive = Layer.effect(
  DocumentSearch,
  Effect.gen(function* () {
    const documents = yield* DocumentsService
    const sales = yield* SalesLists
    const purchases = yield* PurchaseLists
    const suppliers = yield* SupplierList
    const products = yield* ProductList
    const invoices = yield* InvoiceListService
    const bills = yield* BillListService
    const creditNotes = yield* CreditNoteLists
    const payments = yield* PaymentList
    const journals = yield* JournalList
    const stock = yield* StockKeepingService
    const sources = yield* ObjectSources

    /** Serials by a part of them: a number, so nothing is corrected (ADR-0306). */
    const serials = ({ principal, tenantId, text }: Schema.Schema.Type<typeof SearchInput>) =>
      stock.findSerials({ principal, tenantId, text, limit: maxFoundPerList }).pipe(
        Effect.map((found) => ({ ...found, denial: undefined })),
        Effect.catchTag("AuthorizationDenied", (denial) =>
          Effect.succeed({ ...noSerials, denial }),
        ),
        Effect.map(({ units, more, denial }) => ({
          units,
          asked: {
            list: serialList,
            denial,
            more,
            results: units.map(({ id, serial, itemName, status }): SearchResult => ({
              ...unknown,
              id,
              number: serial,
              name: itemName,
              state: status,
            })),
          },
        })),
      )

    /**
     * The party, amount, currency, and state of documents, as a list of references gets them. A serial
     * that was delivered asks for its delivery.
     */
    const describe = Effect.fnUntraced(function* (
      { principal, tenantId }: Schema.Schema.Type<typeof SearchInput>,
      found: ReadonlyArray<{
        readonly list: string
        readonly results: ReadonlyArray<SearchResult>
      }>,
      units: FoundSerials["units"],
    ) {
      const references = [
        ...found.flatMap(({ list, results }) =>
          list === serialList ? [] : results.map(({ id }) => ({ type: list, id })),
        ),
        ...units.flatMap(({ issuedBy }) => (issuedBy?.type === "sales.delivery" ? [issuedBy] : [])),
      ]

      const answers = yield* Effect.forEach(Arr.chunksOf(references, maxReferences), (part) =>
        documents.references({ principal, tenantId, references: part }),
      )

      return new Map(
        answers
          .flat()
          .flatMap(({ id, document }) => (document === null ? [] : [[id, document] as const])),
      )
    })

    return {
      search: Effect.fn("DocumentSearch.search")(function* (raw) {
        const input = yield* Schema.decodeUnknownEffect(SearchInput)(raw)
        const ask = asking(input)
        const { principal, tenantId, text } = input

        const [exact, units, lists, contributed] = yield* Effect.all(
          [
            documents.lookup({ principal, tenantId, number: text }).pipe(
              Effect.map(({ candidates }) => candidates),
              Effect.catchTag("AuthorizationDenied", () => Effect.succeed([])),
            ),
            serials(input),
            Effect.all(
              [
                ask({ name: "sales.customer", list: sales.customers, show: named }),
                ask({ name: "party.supplier", list: suppliers, show: named }),
                ask({
                  name: "product.product",
                  list: products,
                  show: ({ code, name }) => ({ number: code, name }),
                }),
                ask({ name: "sales.quotation", list: sales.quotations, show: numbered }),
                ask({ name: "sales.order", list: sales.orders, show: numbered }),
                ask({ name: "sales.delivery", list: sales.deliveries, show: numbered }),
                ask({
                  name: "sales.customer_return",
                  list: sales.returns,
                  show: ({ number, customerName, status, requestedOn }) => ({
                    number,
                    partyName: customerName,
                    state: status,
                    date: requestedOn,
                  }),
                }),
                ask({ name: "billing.customer_invoice", list: invoices, show: numbered }),
                ask({
                  name: "billing.customer_credit_note",
                  list: creditNotes.customer,
                  show: numbered,
                }),
                ask({ name: "procurement.purchase_order", list: purchases.orders, show: numbered }),
                ask({ name: "procurement.receipt", list: purchases.receipts, show: numbered }),
                ask({ name: "procurement.return", list: purchases.returns, show: numbered }),
                ask({ name: "billing.supplier_bill", list: bills, show: numbered }),
                ask({
                  name: "billing.supplier_credit_note",
                  list: creditNotes.supplier,
                  show: numbered,
                }),
                ask({ name: "settlement.payment", list: payments, show: numbered }),
                ask({
                  name: "accounting.journal",
                  list: journals,
                  show: ({ number, description, total, postingDate }) => ({
                    number,
                    name: description,
                    amount: total,
                    date: postingDate,
                  }),
                }),
              ],
              { concurrency: 4 },
            ),
            Effect.forEach(sources, (source) => askSource(input, source), { concurrency: 2 }).pipe(
              Effect.map((answers) => answers.flat().filter(({ results }) => results.length > 0)),
            ),
          ],
          { concurrency: 2 },
        )

        const [first, ...others] = lists

        // Only a caller who may read none of them is told so; an extension may show a person their own work.
        if (
          contributed.length === 0 &&
          first.denial !== undefined &&
          [...others, units.asked].every(({ denial }) => denial !== undefined)
        ) {
          return yield* Effect.fail(first.denial)
        }

        const found = [
          ...[...lists, units.asked].filter(({ results }) => results.length > 0),
          ...contributed,
        ]

        const details = yield* describe(input, found, units.units)
        const deliveries = new Map(units.units.map(({ id, issuedBy }) => [id, issuedBy?.id]))
        const shown = new Set(found.flatMap(({ results }) => results.map(({ id }) => id)))

        return {
          found: found.map(({ list, more, results }) => ({
            list,
            more,
            results: results.map((result): SearchResult => {
              const delivery = deliveries.get(result.id)
              const document = details.get(delivery ?? result.id)

              if (document === undefined) return result

              if (list === serialList) {
                return { ...result, partyName: document.partyName, date: document.date }
              }

              const { partyName, state, amount, currency, date } = document

              return { ...result, partyName, state, amount, currency, date }
            }),
          })),
          exact: exact.filter(({ id }) => !shown.has(id)),
        } satisfies Search
      }),
    } satisfies DocumentSearch
  }),
)
