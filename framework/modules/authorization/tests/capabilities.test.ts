import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  Capability,
  CapabilityDefinition,
  CapabilityDefinitions,
  CapabilityId,
  beyondWarehouseCapabilities,
  CapabilityIds,
  isCapabilityIdFormat,
  LegacyCapabilityIds,
  tenantOnlyCapabilities,
} from "../mod.ts"

describe("capability naming contract", () => {
  it("keeps the catalog unique and metadata-aligned", () => {
    assert.strictEqual(new Set(CapabilityIds).size, CapabilityIds.length)
    assert.strictEqual(
      new Set(CapabilityDefinitions.map((definition) => definition.id)).size,
      CapabilityDefinitions.length,
    )
    assert.deepStrictEqual(
      CapabilityDefinitions.map((definition) => definition.id),
      Array.from(CapabilityIds),
    )

    for (const definition of CapabilityDefinitions) {
      const segments = definition.id.split(".")
      assert.strictEqual(definition.owner, segments[0])
      assert.strictEqual(definition.resource, segments.length === 2 ? segments[0] : segments[1])
      assert.strictEqual(definition.verb, segments.at(-1))
      assert.strictEqual(definition.version, 1)
      assert.strictEqual(definition.stability, "PUBLIC")
      assert.include(definition.scope, "tenant")
    }
  })

  // ADR-0199: the same for one warehouse; the tests of each module refuse another warehouse.
  it("limits to a warehouse only what its checks name the warehouse for", () => {
    const beyond = new Set<string>(beyondWarehouseCapabilities(CapabilityIds))
    assert.deepStrictEqual(
      new Set(CapabilityIds.filter((id) => !beyond.has(id))),
      new Set<string>([
        "inventory.warehouse.read",
        "inventory.stock.read",
        "inventory.stock.receive",
        "inventory.stock.adjust",
        "inventory.stock.reserve",
        "inventory.stock.release",
        "inventory.stock.fulfill",
        "inventory.stock_transfer.create",
        "inventory.stock_transfer.confirm",
        "inventory.stock_transfer.complete",
        "inventory.stock.issue",
        "inventory.stock.count",
        "inventory.stock_condition.hold",
        "inventory.stock_condition.release",
        "inventory.stock_condition.inspect",
        "procurement.purchase_receipt.receive",
        "quality.inspection.read",
        "quality.inspection.perform",
        "sales.delivery.record",
        "sales.delivery_proof.record",
        "sales.customer_return.receive",
      ]),
    )
  })

  // ADR-0187: a capability joins this list with the test that a limited holder is refused elsewhere.
  it("limits only the capabilities whose checks name the legal entity", () => {
    const tenantOnly = new Set<string>(tenantOnlyCapabilities(CapabilityIds))
    assert.deepStrictEqual(
      CapabilityIds.filter((id) => !tenantOnly.has(id)),
      [
        "sales.customer.create",
        "sales.customer.read",
        "sales.quotation.create",
        "sales.quotation.read",
        "sales.order.create",
        "sales.order.confirm",
        "sales.order.read",
        "sales.order.cancel",
        "procurement.supplier_account.create",
        "procurement.purchase_order.create",
        "procurement.purchase_order_date.record",
        "procurement.purchase_order.confirm",
        "procurement.purchase_order.read",
        "procurement.purchase_order.cancel",
        "procurement.purchase_receipt.receive",
        "inventory.warehouse.read",
        "inventory.warehouse.create",
        "inventory.stock.read",
        "inventory.stock.receive",
        "inventory.stock.adjust",
        "inventory.stock.reserve",
        "inventory.stock.release",
        "inventory.stock.fulfill",
        "inventory.stock_transfer.create",
        "inventory.stock_transfer.confirm",
        "inventory.stock_transfer.complete",
        "accounting.legal_entity.read",
        "accounting.journal.read",
        "accounting.journal.post",
        "accounting.period.read",
        "accounting.period.open",
        "accounting.period.close",
        "accounting.revenue.post",
        "accounting.revenue.reverse",
        "accounting.posting_rule.configure",
        "accounting.posting_rule.read",
        "accounting.document_journal.post",
        "accounting.ledger.read",
        "accounting.opening_balance.post",
        "accounting.migration.sign_off",
        "inventory.stock.issue",
        "inventory.stock.count",
        "inventory.stock_condition.hold",
        "inventory.stock_condition.release",
        "inventory.stock_condition.inspect",
        "inventory.stock_day.close",
        "inventory.stock_day.reopen",
        "inventory.opening_stock.load",
        "inventory.valuation.read",
        "sales.quotation.send",
        "sales.quotation.decide",
        "sales.delivery.record",
        "sales.delivery_proof.record",
        "sales.order_advance.request",
        "sales.order_date.record",
        "sales.customer_return.request",
        "sales.customer_return.receive",
        "sales.invoicing_term.configure",
        "sales.credit_limit.configure",
        "billing.customer_invoice.create",
        "billing.credit_note.create",
        "billing.supplier_bill.create",
        "billing.missing_goods.clear",
        "billing.missing_goods.approve",
        "billing.bill_control.configure",
        "billing.document.read",
        "billing.settlement.apply",
        "billing.imported_artifact.import",
        "billing.opening_item.load",
        "settlement.payment.receive",
        "settlement.payment.make",
        "settlement.payment.approve",
        "settlement.refund.pay",
        "settlement.payment.reverse",
        "settlement.report.read",
        "settlement.bank_account.configure",
        "settlement.cash_drawer.configure",
        "settlement.cash_day.count",
        "settlement.cash_day.approve",
        "settlement.cash_day.reopen",
        "settlement.bank_statement.import",
        "settlement.bank_statement.reconcile",
        "approvals.request.read",
        "situations.situation.read",
        "situations.situation.assign",
        "situations.flow.own",
        "situations.flow.supervise",
        "situations.calendar.configure",
        "insights.kpi_target.set",
        "helpdesk.ticket.create",
        "helpdesk.ticket.read",
        "helpdesk.ticket.assign",
        "helpdesk.ticket.resolve",
        "helpdesk.target.configure",
        "helpdesk.service_agreement.configure",
        "quality.inspection.read",
        "quality.inspection.perform",
        "quality.inspection.release",
        "localization_id.tax_invoice.read",
        "localization_id.tax_invoice.export",
        "localization_id.withholding.read",
        "localization_id.withholding.record",
        "communication.reminder.read",
        "communication.reminder_run.start",
        "communication.reminder_hold.set",
        "communication.reminder_policy.configure",
        "procurement.supplier_price.configure",
        "procurement.supplier_price.read",
        "procurement.purchase_return.create",
        "procurement.purchase_order.approve",
      ],
    )
  })

  it("registers Process Studio capabilities as canonical tenant-scoped identifiers", () => {
    const processCapabilities = [
      "process.catalog.read",
      "process.definition.validate",
      "process.monitor.read",
      "process.inbox.read",
      "process.history.read",
      "process.runtime.retry",
      "process.runtime.compensate",
      "process.runtime.manual_recovery",
    ] as const

    for (const capability of processCapabilities) {
      assert.isTrue(CapabilityIds.includes(capability))
      assert.isDefined(CapabilityDefinitions.find((definition) => definition.id === capability))
    }
  })

  it("accepts canonical shapes and rejects broad or nested names", () => {
    assert.isTrue(isCapabilityIdFormat("party.create"))
    assert.isTrue(isCapabilityIdFormat("inventory.stock_transfer.confirm"))
    assert.isFalse(isCapabilityIdFormat("user_account.write"))
    assert.isFalse(isCapabilityIdFormat("inventory.stock.transfer.confirm"))
    assert.isFalse(isCapabilityIdFormat("Party.Create"))
  })

  it.effect("keeps legacy identifiers outside the assignable capability schema", () =>
    Effect.gen(function* () {
      for (const legacy of LegacyCapabilityIds) {
        assert.strictEqual(
          (yield* Effect.flip(Schema.decodeUnknownEffect(Capability)(legacy)))._tag,
          "SchemaError",
        )
      }

      assert.strictEqual(
        yield* Schema.decodeUnknownEffect(Capability)("identity.user_account.read"),
        "identity.user_account.read",
      )
    }),
  )

  it.effect("validates contributor-shaped identifiers at the schema boundary", () =>
    Effect.gen(function* () {
      assert.strictEqual(
        yield* Schema.decodeUnknownEffect(CapabilityId)("plugin_customer.submit"),
        "plugin_customer.submit",
      )
      assert.strictEqual(
        (yield* Effect.flip(Schema.decodeUnknownEffect(CapabilityId)("sales.customer.manage")))
          ._tag,
        "SchemaError",
      )

      const definition = yield* Schema.decodeUnknownEffect(CapabilityDefinition)({
        id: "plugin_customer.submit",
        owner: "plugin_customer",
        resource: "customer",
        verb: "submit",
        version: 1,
        stability: "EXPERIMENTAL",
        scope: ["tenant"],
      })

      assert.strictEqual(definition.owner, "plugin_customer")
      assert.strictEqual(definition.stability, "EXPERIMENTAL")
    }),
  )
})
