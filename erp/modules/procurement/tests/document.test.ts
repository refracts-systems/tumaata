import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { DocumentContext, DocumentSnapshot } from "../../../../framework/foundation/mod.ts"
import {
  makePurchaseOrderDocumentContext,
  makePurchaseOrderDocumentSnapshot,
  PurchaseOrderDocumentSnapshot,
  PurchaseOrderInvalidState,
} from "../mod.ts"
import { confirmedOrder, snapshotInput } from "../../../../tests/support/purchase-order-document.ts"

describe("purchase order document", () => {
  // [PRC-DOC-1]
  it.effect("creates an owner-local snapshot and context", () =>
    Effect.gen(function* () {
      const snapshot = yield* makePurchaseOrderDocumentSnapshot(confirmedOrder, snapshotInput)

      yield* Schema.decodeUnknownEffect(DocumentSnapshot)(snapshot)
      const context = yield* makePurchaseOrderDocumentContext(snapshot)
      yield* Schema.decodeUnknownEffect(DocumentContext)(context)

      assert.strictEqual(snapshot.source.owner, "procurement")
      assert.strictEqual(snapshot.source.type, "purchase_order")
      assert.strictEqual(context.snapshotChecksum, snapshot.checksum)

      const { payload } = yield* Schema.decodeUnknownEffect(PurchaseOrderDocumentSnapshot)(snapshot)
      assert.strictEqual(snapshot.schemaVersion, 2)
      assert.deepStrictEqual(
        [payload.supplier, payload.lines[0]!.productCode, payload.grandTotal],
        [snapshotInput.supplier, "WIDGET", "27.75"],
      )
    }),
  )

  // [PRC-DOC-1]
  it.effect("keeps snapshot checksums stable across capture timestamps", () =>
    Effect.gen(function* () {
      const first = yield* makePurchaseOrderDocumentSnapshot(confirmedOrder, snapshotInput)

      const second = yield* makePurchaseOrderDocumentSnapshot(confirmedOrder, {
        ...snapshotInput,
        capturedAt: "2026-09-06T01:00:00.000Z",
      })

      assert.strictEqual(first.checksum, second.checksum)
    }),
  )

  // [PRC-DOC-1]
  it.effect("does not render an unconfirmed purchase order", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        makePurchaseOrderDocumentSnapshot(
          { ...confirmedOrder, status: "draft", number: null, confirmedAt: null },
          snapshotInput,
        ),
      )

      assert.instanceOf(error, PurchaseOrderInvalidState)
      assert.strictEqual(error.status, "draft")
    }),
  )
})
