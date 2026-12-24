import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { CalendarDate, uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  type BillingOpeningServiceContract,
  InvoiceKind,
  type OpeningItemProblem,
} from "../../billing/mod.ts"
import type { PartyServiceContract } from "../../party/mod.ts"
import { partyUnknown } from "./address-import.ts"
import type { ImportRowError } from "./contract.ts"
import { type FileLayout, normalizedAmount, requiredTextErrors, rowError } from "./import-file.ts"
import { decodeRows, type FindParties, type ImportScope, planEach } from "./import-plan.ts"
import type { StoredImportRow } from "./store.ts"

/** The only mapping revision so far: fixed headers, named by the code that reads them. */
export const OpenItemMappingRevision = "open-item-csv-v1"

const MaxNumberLength = 64

export const OpenItemRowFields = Schema.Struct({
  legalEntity: Schema.String,
  partySourceId: Schema.String,
  kind: InvoiceKind,
  number: Schema.String,
  invoiceDate: CalendarDate,
  dueDate: Schema.NullOr(CalendarDate),
  currency: Schema.String,
  openAmount: Schema.String,
  openedOn: CalendarDate,
})

export type OpenItemRowFields = Schema.Schema.Type<typeof OpenItemRowFields>

const isKind = Schema.is(InvoiceKind)
const isDate = Schema.is(CalendarDate)
const CurrencyPattern = /^[A-Z]{3}$/

const errorUnless = (valid: boolean, error: ImportRowError) => (valid ? [] : [error])

const dateErrors = (column: string, name: string, value: string) =>
  errorUnless(
    isDate(value),
    rowError(column, "date_invalid", `The ${name} must be a YYYY-MM-DD date.`),
  )

/** A credit note is never due; every other document needs its due date for the aging. */
const dueDateErrors = (kind: string, invoiceDate: string, dueDate: string) => {
  if (kind.endsWith("credit_note")) {
    return errorUnless(
      dueDate === "",
      rowError("due_date", "date_invalid", "A credit note has no due date."),
    )
  }

  return errorUnless(
    isDate(dueDate) && dueDate >= invoiceDate,
    rowError(
      "due_date",
      "date_invalid",
      "The due date must be a YYYY-MM-DD date on or after the document date.",
    ),
  )
}

const numberErrors = (cell: (column: string) => string) =>
  cell("number").length > MaxNumberLength
    ? [rowError("number", "text_too_long", `The number is longer than ${MaxNumberLength}.`)]
    : requiredTextErrors("number", "number", cell)

/**
 * Mapping revision `open-item-csv-v1`: `source_id`, `legal_entity` (its exact name),
 * `party_source_id`, `kind`, `number`, `document_date`, `due_date` (empty for a credit note),
 * `currency`, `open_amount`, and `opened_on`, the cutover date.
 */
export const OpenItemLayout: FileLayout<OpenItemRowFields> = {
  requiredColumns: [
    "legal_entity",
    "party_source_id",
    "kind",
    "number",
    "document_date",
    "due_date",
    "currency",
    "open_amount",
    "opened_on",
  ],
  read: (cell) => {
    const kind = cell("kind").toLowerCase()
    const currency = cell("currency").toUpperCase()
    const openAmount = normalizedAmount(cell("open_amount"))
    const invoiceDate = cell("document_date")
    const dueDate = cell("due_date")
    const openedOn = cell("opened_on")

    const errors = [
      ...requiredTextErrors("legal_entity", "name of the legal entity", cell),
      ...requiredTextErrors("party_source_id", "source id of the party", cell),
      ...errorUnless(
        isKind(kind),
        rowError(
          "kind",
          "document_kind_invalid",
          "The kind must be customer_invoice, customer_credit_note, supplier_bill, or supplier_credit_note.",
        ),
      ),
      ...numberErrors(cell),
      ...dateErrors("document_date", "document date", invoiceDate),
      ...dueDateErrors(kind, invoiceDate, dueDate),
      ...errorUnless(
        CurrencyPattern.test(currency),
        rowError("currency", "currency_invalid", "The currency must be a code such as IDR."),
      ),
      // A separator is refused rather than guessed: `1.500` can be 1500 or 1.5.
      ...errorUnless(
        openAmount !== undefined && /[1-9]/.test(openAmount),
        rowError(
          "open_amount",
          "amount_invalid",
          "The open amount must be above zero, in digits with at most two decimals after a point.",
        ),
      ),
      ...errorUnless(
        isDate(openedOn) && invoiceDate <= openedOn,
        rowError(
          "opened_on",
          "date_invalid",
          "The cutover must be a YYYY-MM-DD date on or after the document date.",
        ),
      ),
    ]

    return {
      errors,
      fields:
        errors.length === 0 && isKind(kind) && openAmount !== undefined
          ? {
              legalEntity: cell("legal_entity"),
              partySourceId: cell("party_source_id"),
              kind,
              number: cell("number"),
              invoiceDate,
              dueDate: dueDate === "" ? null : dueDate,
              currency,
              openAmount,
              openedOn,
            }
          : undefined,
    }
  },
  unique: {
    valueOf: (cell) => {
      const key = [
        cell("legal_entity"),
        cell("party_source_id"),
        cell("kind").toLowerCase(),
        cell("number"),
      ]

      return key.includes("") ? "" : JSON.stringify(key)
    },
    error: rowError(
      "number",
      "document_duplicate",
      "The party has this number more than once for this kind in the file.",
    ),
  },
}

const legalEntityUnknown = rowError(
  "legal_entity",
  "legal_entity_unknown",
  "No legal entity, or more than one, has exactly this name.",
)

const problemErrors = {
  currency_mismatch: rowError(
    "currency",
    "currency_mismatch",
    "The legal entity keeps its ledger in another currency.",
  ),
  already_loaded: rowError(
    "number",
    "document_taken",
    "This document of the party was already loaded.",
  ),
} as const satisfies Record<NonNullable<OpeningItemProblem>, ImportRowError>

/** The legal entities by exact name; a name that two of them share finds none. */
const findLegalEntities = Effect.fn("Onboarding.findLegalEntities")(function* (
  party: PartyServiceContract,
  { principal, tenantId }: ImportScope,
  names: ReadonlySet<string>,
) {
  const found = new Map<string, string>()

  for (const name of names) {
    const entries = yield* party.list({
      principal,
      tenantId,
      search: name,
      kind: "organization",
      limit: 200,
    })

    const [only, ...others] = entries.flatMap((entry) =>
      entry.party.name === name && entry.legalEntityId !== null ? [entry.legalEntityId] : [],
    )

    if (only !== undefined && others.length === 0) found.set(name, only)
  }

  return found
})

/** Loads each open document through Billing, which posts it against migration clearing. */
export const planOpenItems = Effect.fn("Onboarding.planOpenItems")(function* (
  opening: BillingOpeningServiceContract,
  party: PartyServiceContract,
  findParties: FindParties,
  scope: ImportScope,
  stored: ReadonlyArray<StoredImportRow>,
) {
  const { principal, tenantId } = scope
  const rows = yield* decodeRows(OpenItemRowFields, stored)
  const partyIds = yield* findParties(rows.map(({ fields }) => fields.partySourceId))

  const legalEntityIds = yield* findLegalEntities(
    party,
    scope,
    new Set(rows.map(({ fields }) => fields.legalEntity)),
  )

  const resolved = new Map(
    rows.flatMap(({ fields }) => {
      const { legalEntity, partySourceId, ...document } = fields
      const legalEntityId = legalEntityIds.get(legalEntity)
      const partyId = partyIds.get(partySourceId)

      return legalEntityId === undefined || partyId === undefined
        ? []
        : [[fields, { ...document, legalEntityId, partyId }] as const]
    }),
  )

  const items = [...resolved.values()]
  const problems = yield* opening.checkItems({ principal, tenantId, items })
  const problemOf = new Map(items.map((item, index) => [item, problems[index] ?? null]))

  return planEach(rows, (fields) => {
    const item = resolved.get(fields)

    if (item === undefined) {
      return [
        ...(legalEntityIds.has(fields.legalEntity) ? [] : [legalEntityUnknown]),
        ...(partyIds.has(fields.partySourceId) ? [] : [partyUnknown]),
      ]
    }

    const problem = problemOf.get(item) ?? null

    return problem === null
      ? Effect.map(
          opening.loadItem({ principal, tenantId, invoiceId: uuidv7(), ...item }),
          ({ id }) => id,
        )
      : [problemErrors[problem]]
  })
})
