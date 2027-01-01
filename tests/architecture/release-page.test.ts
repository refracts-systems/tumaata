import { assert, it } from "@effect/vitest"

import { releasePage } from "../../tooling/release-page.ts"

it("joins wrapped sentences and completes links, and leaves code and lists as they are", () => {
  const notes = [
    "# tumaata v1.2.3",
    "",
    "See [the",
    "guide](../../docs/a.md) first.",
    "",
    "- One thing",
    "  that wraps.",
    "- Another.",
    "",
    "```sh",
    "first",
    "second",
    "```",
    "",
  ]

  assert.deepStrictEqual(releasePage(notes.join("\n"), "https://host/blob/v1.2.3").split("\n"), [
    "# tumaata v1.2.3",
    "",
    "See [the guide](https://host/blob/v1.2.3/docs/a.md) first.",
    "",
    "- One thing that wraps.",
    "- Another.",
    "",
    "```sh",
    "first",
    "second",
    "```",
    "",
  ])
})
