import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import { PartyKind, PartyRole, type PartyService } from "../../party/mod.ts"
import type { ImportRowError } from "./contract.ts"
import { type FileLayout, rowError } from "./import-file.ts"
import { decodeRows, type ImportScope, planEach } from "./import-plan.ts"
import type { StoredImportRow } from "./store.ts"

/** The only mapping revision so far: fixed headers, named by the code that reads them. */
export const PartyMappingRevision = "party-csv-v1"

/** What a valid row hands the owner command: the Party's kind and name, and an optional role. */
export const PartyRowFields = Schema.Struct({
  kind: PartyKind,
  name: Schema.String,
  role: Schema.NullOr(PartyRole),
})

export type PartyRowFields = Schema.Schema.Type<typeof PartyRowFields>

const isKind = Schema.is(PartyKind)
const isRole = Schema.is(PartyRole)

/** Mapping revision `party-csv-v1`: `source_id`, `kind`, `name`, and an optional `role`. */
export const PartyLayout: FileLayout<PartyRowFields> = {
  requiredColumns: ["kind", "name"],
  read: (cell) => {
    const kind = cell("kind").toLowerCase()
    const name = cell("name")
    const role = cell("role").toLowerCase()
    const errors: Array<ImportRowError> = []

    if (!isKind(kind)) {
      errors.push(rowError("kind", "kind_invalid", "The kind must be person or organization."))
    }

    if (name === "") errors.push(rowError("name", "name_blank", "The name is required."))

    if (role !== "" && !isRole(role)) {
      errors.push(
        rowError(
          "role",
          "role_invalid",
          "The role must be customer, supplier, employee, or partner.",
        ),
      )
    }

    return {
      errors,
      fields:
        errors.length === 0 && isKind(kind)
          ? { kind, name, role: isRole(role) ? role : null }
          : undefined,
    }
  },
}

/** Creates the Party through its owner commands: `create`, then `assignRole` when a role is mapped. */
const applyPartyRow = Effect.fn("Onboarding.applyPartyRow")(function* (
  party: PartyService,
  principal: Schema.Codec.Encoded<typeof Principal>,
  tenantId: string,
  fields: PartyRowFields,
) {
  const created = yield* party.create({ principal, tenantId, kind: fields.kind, name: fields.name })

  if (fields.role !== null) {
    yield* party.assignRole({ principal, tenantId, partyId: created.id, role: fields.role })
  }

  return created.id
})

/** Creates every Party: nothing the owner holds can refuse one. */
export const planParties = Effect.fn("Onboarding.planParties")(function* (
  party: PartyService,
  { principal, tenantId }: ImportScope,
  stored: ReadonlyArray<StoredImportRow>,
) {
  return planEach(yield* decodeRows(PartyRowFields, stored), (fields) =>
    applyPartyRow(party, principal, tenantId, fields),
  )
})
