import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { SettlementSide, type SettlementServiceContract } from "../../settlement/mod.ts"
import { partyUnknown } from "./address-import.ts"
import { codeErrors, type FileLayout, requiredTextErrors, rowError } from "./import-file.ts"
import { decodeRows, type FindParties, type ImportScope, planEach } from "./import-plan.ts"
import type { StoredImportRow } from "./store.ts"

/** The only mapping revisions so far: fixed headers, named by the code that reads them. */
export const PaymentTermMappingRevision = "payment-term-csv-v1"

export const PartyTermMappingRevision = "party-term-csv-v1"

const MaxNetDays = 3_650

export const PaymentTermRowFields = Schema.Struct({
  code: Schema.String,
  name: Schema.String,
  netDays: Schema.String,
})

export type PaymentTermRowFields = Schema.Schema.Type<typeof PaymentTermRowFields>

export const PartyTermRowFields = Schema.Struct({
  partySourceId: Schema.String,
  side: SettlementSide,
  termCode: Schema.String,
})

export type PartyTermRowFields = Schema.Schema.Type<typeof PartyTermRowFields>

const isSide = Schema.is(SettlementSide)

/** `030` and `30` are the same content. */
const normalizedDays = (value: string) =>
  /^\d{1,4}$/.test(value) && Number(value) <= MaxNetDays ? String(Number(value)) : undefined

/** Mapping revision `payment-term-csv-v1`: `source_id`, `code`, `name`, and `net_days`. */
export const PaymentTermLayout: FileLayout<PaymentTermRowFields> = {
  requiredColumns: ["code", "name", "net_days"],
  read: (cell) => {
    const code = cell("code").toUpperCase()
    const netDays = normalizedDays(cell("net_days"))

    const errors = [
      ...codeErrors("code", "payment term code", code),
      ...requiredTextErrors("name", "name", cell),
      ...(netDays === undefined
        ? [
            rowError(
              "net_days",
              "days_invalid",
              `The days must be a whole number from 0 to ${MaxNetDays}.`,
            ),
          ]
        : []),
    ]

    return {
      errors,
      fields:
        errors.length === 0 && netDays !== undefined
          ? { code, name: cell("name"), netDays }
          : undefined,
    }
  },
  unique: {
    valueOf: (cell) => cell("code").toUpperCase(),
    error: rowError("code", "code_duplicate", "The code appears more than once in the file."),
  },
}

/**
 * Mapping revision `party-term-csv-v1`: `source_id`, `party_source_id`, `side` (`receivable` for a
 * customer, `payable` for a supplier), and `payment_term`, the code of a term.
 */
export const PartyTermLayout: FileLayout<PartyTermRowFields> = {
  requiredColumns: ["party_source_id", "side", "payment_term"],
  read: (cell) => {
    const side = cell("side").toLowerCase()
    const termCode = cell("payment_term").toUpperCase()

    const errors = [
      ...requiredTextErrors("party_source_id", "source id of the party", cell),
      ...(isSide(side)
        ? []
        : [
            rowError(
              "side",
              "side_invalid",
              "The side must be receivable (the party pays you) or payable (you pay the party).",
            ),
          ]),
      ...codeErrors("payment_term", "payment term code", termCode),
    ]

    return {
      errors,
      fields:
        errors.length === 0 && isSide(side)
          ? { partySourceId: cell("party_source_id"), side, termCode }
          : undefined,
    }
  },
  unique: {
    valueOf: (cell) => {
      const key = [cell("party_source_id"), cell("side").toLowerCase()]

      return key.includes("") ? "" : JSON.stringify(key)
    },
    error: rowError(
      "party_source_id",
      "term_duplicate",
      "The party appears more than once for this side in the file.",
    ),
  },
}

const termCodeTaken = rowError(
  "code",
  "code_taken",
  "A payment term with this code already exists and was not created by this source.",
)

const termUnknown = rowError(
  "payment_term",
  "term_unknown",
  "No payment term has this code. Import or create the term first.",
)

const termTaken = rowError(
  "payment_term",
  "term_taken",
  "The party already has a payment term for this side.",
)

/** Creates each payment term through its owner command. */
export const planPaymentTerms = Effect.fn("Onboarding.planPaymentTerms")(function* (
  settlement: SettlementServiceContract,
  { principal, tenantId }: ImportScope,
  stored: ReadonlyArray<StoredImportRow>,
) {
  const rows = yield* decodeRows(PaymentTermRowFields, stored)
  const terms = yield* settlement.listPaymentTerms({ principal, tenantId })
  const taken = new Set(terms.map((term) => term.code))

  return planEach(rows, ({ code, name, netDays }) =>
    taken.has(code)
      ? [termCodeTaken]
      : Effect.map(
          settlement.createPaymentTerm({
            principal,
            tenantId,
            code,
            name,
            netDays: Number(netDays),
          }),
          ({ id }) => id,
        ),
  )
})

/** Gives each Party its payment term for a side, and never replaces one. */
export const planPartyTerms = Effect.fn("Onboarding.planPartyTerms")(function* (
  settlement: SettlementServiceContract,
  findParties: FindParties,
  { principal, tenantId }: ImportScope,
  stored: ReadonlyArray<StoredImportRow>,
) {
  const rows = yield* decodeRows(PartyTermRowFields, stored)
  const partyIds = yield* findParties(rows.map(({ fields }) => fields.partySourceId))
  const terms = yield* settlement.listPaymentTerms({ principal, tenantId })
  const termIds = new Map(terms.map((term) => [term.code, term.id]))

  const held = yield* settlement.listPartyTerms({
    principal,
    tenantId,
    partyIds: [...partyIds.values()],
  })

  const taken = new Set(held.map(({ partyId, side }) => `${partyId}/${side}`))

  return planEach(rows, ({ partySourceId, side, termCode }) => {
    const partyId = partyIds.get(partySourceId)
    const paymentTermId = termIds.get(termCode)

    if (partyId === undefined || paymentTermId === undefined) {
      return [
        ...(partyId === undefined ? [partyUnknown] : []),
        ...(paymentTermId === undefined ? [termUnknown] : []),
      ]
    }

    if (taken.has(`${partyId}/${side}`)) return [termTaken]

    return Effect.map(
      settlement.assignPartyTerm({
        principal,
        tenantId,
        partyId,
        side,
        paymentTermId,
        onlyIfNone: true,
      }),
      ({ id }) => id,
    )
  })
})
