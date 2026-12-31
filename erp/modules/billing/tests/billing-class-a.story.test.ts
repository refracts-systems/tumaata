import { assert, describe, it } from "@effect/vitest"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

import * as Domain from "../../../../framework/foundation/domain-model/mod.ts"
import {
  ApplySettlement,
  Billing,
  BillLineNotOnOrder,
  BillingDocument,
  BillingDocumentNotFound,
  CompleteRender,
  InvoiceRender,
  PostSupplierBill,
  RecordRenderInput,
  RenderArtifactExists,
  RenderArtifactStored,
  RenderInputConflict,
  RenderInputMissing,
  RenderInputRecorded,
  SettlementApplied,
  SettlementConflict,
  SettlementExceedsOpenAmount,
  SupplierBillPosted,
} from "../src/domain-model.ts"
import { decideSettlement, SettlementDecision } from "../src/settlement-decision.ts"

const { Story } = Domain

const story = Story.make(Billing)

const lineA = "01900000-0000-7000-8000-00000000000a"
const lineB = "01900000-0000-7000-8000-00000000000b"
const productA = "01900000-0000-7000-8000-0000000000a1"
const doc = BillingDocument.ref("inv-1")
const render = InvoiceRender.ref("inv-1")

const posted = (total: string) =>
  new SupplierBillPosted({
    total,
    matchedValue: total,
    quantityDifference: "0.00",
    priceDifference: "0.00",
  })

const source = (id: string) => ({ type: "billing.customer_credit_note", id })

const settle = (target: ApplySettlement["target"], amount: string, id: string) =>
  new ApplySettlement({ target, amount, source: source(id), settledOn: "2026-11-01" })

const openAmountOf = (state: typeof BillingDocument.definition.state.Type) =>
  Predicate.isTagged(state, "Posted") ? state.openAmount : undefined

const settled = (amount: string, id: string, openAfter: string) =>
  new SettlementApplied({ amount, source: source(id), settledOn: "2026-11-01", openAfter })

describe("Billing on Alchemy", () => {
  it.effect("the model is well defined", () => story())

  // [BIL-SET-1]
  it.effect("settles up to the open amount and lowers it each time", () =>
    story(
      Story.given(doc, posted("100.00")),
      Story.when(settle(doc.id, "40.00", "s-1")),
      Story.then(doc, settled("40.00", "s-1", "60.00")),
      Story.when(settle(doc.id, "60.00", "s-2")),
      Story.then(doc, settled("60.00", "s-2", "0.00")),
      Story.state(doc, (state) => assert.strictEqual(openAmountOf(state), "0.00")),
    ),
  )

  // [BIL-SET-1]
  it.effect("refuses a settlement above the open amount and changes nothing", () =>
    story(
      Story.given(doc, posted("100.00"), settled("40.00", "s-1", "60.00")),
      Story.when(settle(doc.id, "60.01", "s-2")),
      Story.rejected(new SettlementExceedsOpenAmount({ openAmount: "60.00", requested: "60.01" })),
      Story.then(doc),
      Story.when(settle(doc.id, "60.00", "s-2")),
      Story.then(doc, settled("60.00", "s-2", "0.00")),
      Story.when(settle(doc.id, "0.01", "s-3")),
      Story.rejected(new SettlementExceedsOpenAmount({ openAmount: "0.00", requested: "0.01" })),
      Story.then(doc),
    ),
  )

  // [BIL-SET-1]
  it.effect(
    "applies a source once: the same amount again is a no-op, another amount conflicts",
    () =>
      story(
        Story.given(doc, posted("100.00"), settled("40.00", "s-1", "60.00")),
        Story.when(settle(doc.id, "40.00", "s-1")),
        Story.then(doc),
        Story.when(settle(doc.id, "41.00", "s-1")),
        Story.rejected(new SettlementConflict({ sourceId: "s-1" })),
        Story.then(doc),
      ),
  )

  // [BIL-SET-1]
  it.effect("keeps a replay a no-op after the document is fully settled", () =>
    story(
      Story.given(doc, posted("100.00"), settled("100.00", "s-1", "0.00")),
      Story.when(settle(doc.id, "100.00", "s-1")),
      Story.then(doc),
      Story.when(settle(doc.id, "100.01", "s-1")),
      Story.rejected(new SettlementConflict({ sourceId: "s-1" })),
    ),
  )

  // [BIL-SET-1]
  it.effect("settles only a posted document", () =>
    story(Story.when(settle(doc.id, "1.00", "s-1")), Story.rejected(new BillingDocumentNotFound())),
  )

  // [BIL-SET-1]
  it.prop(
    "never takes more than the open amount, for any open amount, amount and prior settlement",
    {
      open: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
      amount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
      prior: Schema.UndefinedOr(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))),
    },
    ({ open, amount, prior }) => {
      const decision = decideSettlement({
        open: BigInt(open),
        amount: BigInt(amount),
        prior: prior === undefined ? undefined : BigInt(prior),
      })

      if (prior !== undefined) {
        assert.strictEqual(decision._tag, prior === amount ? "Replay" : "Conflict")

        return
      }

      assert.strictEqual(decision._tag, amount > open ? "ExceedsOpenAmount" : "Apply")

      if (SettlementDecision.$is("Apply")(decision)) {
        assert.strictEqual(decision.openAfter, BigInt(open - amount))
        assert.isTrue(decision.openAfter >= 0n)
      }
    },
  )

  const orderLine = (received: string, returned = "0") => ({
    purchaseOrderLineId: lineA,
    productId: productA,
    ordered: "20",
    received,
    closed: "0",
    returned,
    unitPrice: "4.00",
    taxCodeId: null,
    description: null,
  })

  const bill = (
    target: PostSupplierBill["target"],
    quantity: string,
    unitPrice: string,
    options: {
      readonly received?: string
      readonly billed?: string
      readonly lineId?: string
    } = {},
  ) =>
    new PostSupplierBill({
      target,
      total: "999.00",
      lines: [{ purchaseOrderLineId: options.lineId ?? lineA, quantity, unitPrice }],
      orderLines: [orderLine(options.received ?? "10")],
      billed: { [lineA]: options.billed ?? "0" },
      credited: {},
    })

  // [BIL-BILL-1]
  it.effect("posts a bill beyond receipt, and says what is not here and what costs more", () =>
    story(
      Story.when(bill(doc.id, "12", "5.00")),
      Story.then(
        doc,
        // All 12 clear at the order's 4.00; 2 are missing at 5.00, and 10 cost 1.00 more.
        new SupplierBillPosted({
          total: "999.00",
          matchedValue: "48.00",
          quantityDifference: "10.00",
          priceDifference: "10.00",
        }),
      ),
    ),
  )

  // [BIL-BILL-1]
  it.effect("refuses a line that is not on the order", () =>
    story(
      Story.when(bill(doc.id, "1", "4.00", { lineId: lineB })),
      Story.rejected(new BillLineNotOnOrder({ purchaseOrderLineId: lineB })),
      Story.then(doc),
    ),
  )

  // [BIL-BILL-1]
  it.effect("counts earlier bills against receipt", () =>
    story(
      Story.when(bill(doc.id, "5", "4.00", { billed: "8", received: "10" })),
      Story.then(
        doc,
        new SupplierBillPosted({
          total: "999.00",
          matchedValue: "20.00",
          quantityDifference: "12.00",
          priceDifference: "0.00",
        }),
      ),
    ),
  )

  // A repeated bill id returns the posted bill (BIL-DOC-1; stated here so the model matches production).
  it.effect("posts a bill id once: repeating it returns the posted bill", () =>
    story(
      Story.given(doc, posted("50.00")),
      Story.when(bill(doc.id, "12", "5.00")),
      Story.then(doc),
    ),
  )

  // BIL-RENDER-2 is PostgreSQL's (constraints); this states what the tables do for one invoice. The
  // identifier is not bracketed for BIL-RENDER-1: RULES.md marks it unenforced and the modules test
  // fails a test that names an unenforced rule.
  // [BIL-RENDER-2]
  it.effect("issues one artifact per invoice, bound to the staged input", () =>
    story(
      Story.when(
        new CompleteRender({
          target: render.id,
          artifactId: "a-1",
          contentHash: "h-1",
          pageCount: 1,
        }),
      ),
      Story.rejected(new RenderInputMissing()),
      Story.when(
        new RecordRenderInput({
          target: render.id,
          snapshotId: "s-1",
          astId: "ast-1",
          renderFingerprint: "f-1",
        }),
      ),
      Story.then(
        render,
        new RenderInputRecorded({ snapshotId: "s-1", astId: "ast-1", renderFingerprint: "f-1" }),
      ),
      Story.when(
        new CompleteRender({
          target: render.id,
          artifactId: "a-1",
          contentHash: "h-1",
          pageCount: 2,
        }),
      ),
      Story.then(
        render,
        new RenderArtifactStored({
          artifactId: "a-1",
          snapshotId: "s-1",
          astId: "ast-1",
          renderFingerprint: "f-1",
          contentHash: "h-1",
          pageCount: 2,
        }),
      ),
      Story.when(
        new CompleteRender({
          target: render.id,
          artifactId: "a-2",
          contentHash: "h-2",
          pageCount: 2,
        }),
      ),
      Story.rejected(new RenderArtifactExists()),
      Story.then(render),
    ),
  )

  // [BIL-RENDER-2]
  it.effect("keeps the staged input immutable: the same input repeats, another conflicts", () =>
    story(
      Story.given(
        render,
        new RenderInputRecorded({ snapshotId: "s-1", astId: "ast-1", renderFingerprint: "f-1" }),
      ),
      Story.when(
        new RecordRenderInput({
          target: render.id,
          snapshotId: "s-1",
          astId: "ast-1",
          renderFingerprint: "f-1",
        }),
      ),
      Story.then(render),
      Story.when(
        new RecordRenderInput({
          target: render.id,
          snapshotId: "s-1",
          astId: "ast-1",
          renderFingerprint: "f-2",
        }),
      ),
      Story.rejected(new RenderInputConflict()),
      Story.then(render),
    ),
  )

  // Evaluation only: rendering is a separate lifecycle and never touches the invoice. What the
  // model cannot state is that no production runtime composes the worker or sends mail.
  it.effect("an evaluation render leaves the document it renders untouched", () =>
    story(
      Story.given(doc, posted("100.00")),
      Story.given(
        render,
        new RenderInputRecorded({ snapshotId: "s-1", astId: "ast-1", renderFingerprint: "f-1" }),
      ),
      Story.when(
        new CompleteRender({
          target: render.id,
          artifactId: "a-1",
          contentHash: "h-1",
          pageCount: 1,
        }),
      ),
      Story.then(
        render,
        new RenderArtifactStored({
          artifactId: "a-1",
          snapshotId: "s-1",
          astId: "ast-1",
          renderFingerprint: "f-1",
          contentHash: "h-1",
          pageCount: 1,
        }),
      ),
      Story.then(doc),
      Story.state(doc, (state) => assert.strictEqual(openAmountOf(state), "100.00")),
    ),
  )
})
