import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { decideDraftWrite, hashDraftWrite } from "../mod.ts"

describe("draft writes", () => {
  it("applies a write to the revision its writer read", () => {
    assert.strictEqual(
      decideDraftWrite({ revision: 3, hash: "a" }, { revision: 3, hash: "b" }),
      "apply",
    )
  })

  it("answers the last write again when it is repeated", () => {
    assert.strictEqual(
      decideDraftWrite({ revision: 4, hash: "b" }, { revision: 3, hash: "b" }),
      "repeated",
    )
    assert.strictEqual(
      decideDraftWrite({ revision: 1, hash: "b" }, { revision: 0, hash: "b" }),
      "repeated",
    )
  })

  it("refuses a write over what somebody else wrote", () => {
    const asked = { revision: 3, hash: "b" }

    for (const stored of [
      { revision: 4, hash: "c" },
      { revision: 4, hash: null },
      { revision: 5, hash: "b" },
      { revision: 2, hash: "b" },
    ]) {
      assert.strictEqual(decideDraftWrite(stored, asked), "changed")
    }
  })

  it.effect("tells writes apart by writer and content, and not by the order of the keys", () =>
    Effect.gen(function* () {
      const written = yield* hashDraftWrite("ana", { currency: "IDR", lines: [1, 2] })

      assert.strictEqual(yield* hashDraftWrite("ana", { lines: [1, 2], currency: "IDR" }), written)
      assert.notStrictEqual(
        yield* hashDraftWrite("ben", { currency: "IDR", lines: [1, 2] }),
        written,
      )
      assert.notStrictEqual(
        yield* hashDraftWrite("ana", { currency: "IDR", lines: [2, 1] }),
        written,
      )
    }),
  )
})
