import { assert, it } from "@effect/vitest"

import { nitkuRejection, placeRejection } from "../src/identifiers.ts"

const owner = [
  { scheme: "NIK", value: "3171234567890001" },
  { scheme: "NPWP", value: "01.234.567.8-901.000" },
]

it("takes a NITKU only under the taxpayer number of its party", () => {
  // A 15-digit NPWP is the 16-digit one without its first zero.
  assert.isUndefined(nitkuRejection("0012345678901000000001", owner))
  assert.isUndefined(
    nitkuRejection("1234567890123456000002", [{ scheme: "NPWP", value: "1234567890123456" }]),
  )

  for (const value of ["0012345678901000", "001234567890100000000A", "0012345678901000.000001"])
    assert.include(nitkuRejection(value, owner) ?? "", "22 digits")

  assert.include(nitkuRejection("9912345678901000000001", owner) ?? "", "NPWP of its party")
  assert.include(nitkuRejection("0012345678901000000001", owner.slice(0, 1)) ?? "", "first")
  assert.isUndefined(placeRejection({ scheme: "SIRET", value: "1", ownerIdentifiers: [] }))
})
