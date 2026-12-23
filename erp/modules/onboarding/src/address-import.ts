import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { AddressPurpose, type PartyContactServiceContract } from "../../party/mod.ts"
import { type FileLayout, optionalTextErrors, requiredTextErrors, rowError } from "./import-file.ts"
import { decodeRows, type FindParties, type ImportScope, planEach } from "./import-plan.ts"
import type { StoredImportRow } from "./store.ts"

/** The only mapping revision so far: fixed headers, named by the code that reads them. */
export const AddressMappingRevision = "address-csv-v1"

const YesNo = Schema.Literals(["yes", "no"])

export const AddressRowFields = Schema.Struct({
  partySourceId: Schema.String,
  purpose: AddressPurpose,
  line1: Schema.String,
  line2: Schema.NullOr(Schema.String),
  city: Schema.String,
  region: Schema.NullOr(Schema.String),
  postalCode: Schema.NullOr(Schema.String),
  countryCode: Schema.String,
  primary: YesNo,
})

export type AddressRowFields = Schema.Schema.Type<typeof AddressRowFields>

const isPurpose = Schema.is(AddressPurpose)
const isYesNo = Schema.is(YesNo)
const CountryPattern = /^[A-Z]{2}$/

const textOrNull = (value: string) => (value === "" ? null : value)

/** An invoice needs a primary billing address, so an empty cell never makes a secondary one. */
const primaryCell = (cell: (column: string) => string) => cell("primary").toLowerCase() || "yes"

export const partyUnknown = rowError(
  "party_source_id",
  "party_unknown",
  "No party with this source id was imported from this source. Import the party first.",
)

const primaryTaken = rowError(
  "primary",
  "primary_taken",
  "The party already has a primary address for this purpose. Set primary to no to add another one.",
)

/**
 * Mapping revision `address-csv-v1`: `source_id`, `party_source_id`, `purpose`, `line1`, `city`,
 * `country_code`, and the optional `line2`, `region`, `postal_code`, and `primary` (yes when empty).
 */
export const AddressLayout: FileLayout<AddressRowFields> = {
  requiredColumns: ["party_source_id", "purpose", "line1", "city", "country_code"],
  read: (cell) => {
    const purpose = cell("purpose").toLowerCase()
    const countryCode = cell("country_code").toUpperCase()
    const primary = primaryCell(cell)

    const errors = [
      ...requiredTextErrors("party_source_id", "source id of the party", cell),
      ...(isPurpose(purpose)
        ? []
        : [
            rowError(
              "purpose",
              "purpose_invalid",
              "The purpose must be billing, shipping, or registered.",
            ),
          ]),
      ...requiredTextErrors("line1", "first address line", cell),
      ...optionalTextErrors("line2", "second address line", cell),
      ...requiredTextErrors("city", "city", cell),
      ...optionalTextErrors("region", "region", cell),
      ...optionalTextErrors("postal_code", "postal code", cell),
      ...(CountryPattern.test(countryCode)
        ? []
        : [
            rowError(
              "country_code",
              "country_invalid",
              "The country must be a two-letter code, such as ID.",
            ),
          ]),
      ...(isYesNo(primary)
        ? []
        : [rowError("primary", "primary_invalid", "The primary cell must be yes, no, or empty.")]),
    ]

    return {
      errors,
      fields:
        errors.length === 0 && isPurpose(purpose) && isYesNo(primary)
          ? {
              partySourceId: cell("party_source_id"),
              purpose,
              line1: cell("line1"),
              line2: textOrNull(cell("line2")),
              city: cell("city"),
              region: textOrNull(cell("region")),
              postalCode: textOrNull(cell("postal_code")),
              countryCode,
              primary,
            }
          : undefined,
    }
  },
  unique: {
    valueOf: (cell) => {
      const key = [cell("party_source_id"), cell("purpose").toLowerCase()]

      return key.includes("") || primaryCell(cell) !== "yes" ? "" : JSON.stringify(key)
    },
    error: rowError(
      "primary",
      "address_duplicate",
      "The file has more than one primary address of the party for this purpose.",
    ),
  },
}

const primaryKey = (partyId: string, purpose: string) => `${partyId}/${purpose}`

/** Adds each address to a Party that the same source imported, and never replaces a primary one. */
export const planAddresses = Effect.fn("Onboarding.planAddresses")(function* (
  contacts: PartyContactServiceContract,
  findParties: FindParties,
  { principal, tenantId }: ImportScope,
  stored: ReadonlyArray<StoredImportRow>,
) {
  const rows = yield* decodeRows(AddressRowFields, stored)
  const partyIds = yield* findParties(rows.map(({ fields }) => fields.partySourceId))

  const held = yield* contacts.listPrimaryAddresses({
    principal,
    tenantId,
    partyIds: [...partyIds.values()],
  })

  const taken = new Set(held.map(({ partyId, purpose }) => primaryKey(partyId, purpose)))

  return planEach(rows, ({ partySourceId, line2, region, postalCode, primary, ...address }) => {
    const partyId = partyIds.get(partySourceId)

    if (partyId === undefined) return [partyUnknown]

    if (primary === "yes" && taken.has(primaryKey(partyId, address.purpose))) return [primaryTaken]

    const optional = Object.fromEntries(
      Object.entries({ line2, region, postalCode }).filter(([, value]) => value !== null),
    )

    return Effect.map(
      contacts.addAddress({
        principal,
        tenantId,
        partyId,
        ...address,
        ...optional,
        primary: primary === "yes",
        keepPrimary: true,
      }),
      ({ id }) => id,
    )
  })
})
