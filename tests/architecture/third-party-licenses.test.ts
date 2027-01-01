import { assert, it } from "@effect/vitest"

import { thirdPartyLicenses } from "../../tooling/production/licenses.ts"

it("lists the licenses of bundled packages, fonts, and the crates of the document engine", () => {
  const text = thirdPartyLicenses(
    ["erp/runtime/api/mod.ts", "node_modules/effect/dist/Effect.js"],
    ["node_modules/@expo-google-fonts/noto-sans"],
  )

  // The crates fail here when their lock file changed after they were recorded.
  for (const name of [
    "effect ",
    "@expo-google-fonts/noto-sans ",
    "typst-pdf ",
    "pgque/NOTICE.txt",
  ]) {
    assert.include(text, `\n${name}`)
  }

  assert.notInclude(text, "erp/runtime")
})
