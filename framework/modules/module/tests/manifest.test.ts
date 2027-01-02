import { assert, describe, it } from "@effect/vitest"

import { defineModule, validateModuleRegistry } from "../mod.ts"
import type { EventCatalogEntry, ModuleManifest } from "../mod.ts"
import { partial } from "../../../../tests/support/partial.ts"

const empty = {
  layer: "erp",
  dependsOn: [],
  schemas: [],
  capabilities: {},
  actions: [],
  events: [],
  consumes: [],
  http: [],
  pages: [],
} as const

const releasedEvent = (owningDomain: string, id: string) =>
  partial<EventCatalogEntry>()({ id, owningDomain })

const failuresOf = (manifests: ReadonlyArray<ModuleManifest>) => validateModuleRegistry(manifests)

describe("module registry", () => {
  it("accepts an acyclic set with declared dependencies and consumed events", () => {
    const orders = defineModule({
      ...empty,
      name: "orders",
      schemas: ["orders"],
      capabilities: { read: "orders.order.read" },
      events: [releasedEvent("orders", "orders.order.confirmed")],
      http: ["Orders"],
      pages: ["/orders"],
    })

    const mail = defineModule({
      ...empty,
      name: "mail",
      dependsOn: ["orders"],
      consumes: ["orders.order.confirmed"],
    })

    assert.deepStrictEqual(failuresOf([orders, mail]), [])
  })

  it("rejects unknown dependencies, cycles, and duplicate names", () => {
    const failures = failuresOf([
      { ...empty, name: "a", dependsOn: ["b"] },
      { ...empty, name: "b", dependsOn: ["a", "missing"] },
    ])

    assert.isTrue(failures.some((failure) => failure.includes("unknown module missing")))
    assert.isTrue(failures.some((failure) => failure.startsWith("module dependency cycle")))
    assert.isTrue(
      failuresOf([
        { ...empty, name: "a" },
        { ...empty, name: "a" },
      ]).some((failure) => failure.includes("registered twice")),
    )
  })

  it("rejects contracts outside the module's namespace", () => {
    const failures = failuresOf([
      {
        ...empty,
        name: "orders",
        capabilities: { read: "sales.order.read" },
        events: [releasedEvent("sales", "sales.order.confirmed")],
      },
    ])

    assert.isTrue(failures.some((failure) => failure.includes("must start with orders.")))
    assert.isTrue(failures.some((failure) => failure.includes("releases sales.order.confirmed")))
  })

  it("accepts objects that the module owns and can read, each once", () => {
    const order = {
      type: "orders.order",
      words: { id: "Pesanan", en: "Order" },
      read: "orders.read",
    }

    const failures = (...objects: NonNullable<ModuleManifest["objects"]>) =>
      failuresOf([{ ...empty, name: "orders", capabilities: { read: "orders.read" }, objects }])

    assert.deepStrictEqual(failures(order), [])
    assert.deepStrictEqual(failures(order, order), ["orders declares object orders.order twice"])
    assert.deepStrictEqual(failures({ ...order, type: "sales.order" }), [
      'orders object "sales.order" must look like orders.some_name',
    ])
    assert.deepStrictEqual(failures({ ...order, read: "orders.order.read" }), [
      "orders object orders.order is read with undeclared orders.order.read",
    ])
    assert.deepStrictEqual(failures({ ...order, words: { id: "Pesanan", en: " " } }), [
      "orders object orders.order needs a word in Indonesian and in English",
    ])
  })

  it("accepts an extension point on the module's own document and rejects another's", () => {
    const sales = defineModule({
      ...empty,
      name: "sales",
      extensionPoints: [{ kind: "custom-fields", documentType: "sales.customer" }],
    })

    assert.deepStrictEqual(failuresOf([sales]), [])

    assert.deepStrictEqual(
      failuresOf([
        {
          ...empty,
          name: "mail",
          extensionPoints: [{ kind: "custom-fields", documentType: "sales.customer" }],
        },
      ]),
      ["mail releases custom-fields for sales.customer, which it does not own"],
    )
  })

  it("accepts a print layout point and rejects one without a column or with a repeated option", () => {
    const point = {
      kind: "print-layout",
      documentType: "billing.customer_invoice",
      fields: ["due_date"],
      columns: ["description", "quantity"],
      rules: ["customer"],
    } as const

    const billing = (...extensionPoints: ModuleManifest["extensionPoints"] & {}) =>
      defineModule({ ...empty, name: "billing", extensionPoints })

    assert.deepStrictEqual(failuresOf([billing(point)]), [])
    assert.deepStrictEqual(failuresOf([billing({ ...point, columns: [] })]), [
      "billing releases print-layout for billing.customer_invoice without a column",
    ])
    assert.deepStrictEqual(failuresOf([billing({ ...point, fields: ["description"] })]), [
      "billing releases print-layout for billing.customer_invoice with a repeated option",
    ])
    assert.deepStrictEqual(failuresOf([billing(point, point)]), [
      "billing releases print-layout billing.customer_invoice twice",
    ])
  })

  it("rejects shared ownership and consumption without a dependency", () => {
    const failures = failuresOf([
      { ...empty, name: "a", schemas: ["shared"], http: ["Same"] },
      { ...empty, name: "b", schemas: ["shared"], http: ["Same"], consumes: ["a.thing.done"] },
    ])

    assert.isTrue(failures.some((failure) => failure.includes("schema shared is declared")))
    assert.isTrue(failures.some((failure) => failure.includes("http Same is declared")))
    assert.isTrue(failures.some((failure) => failure.includes("no declared dependency releases")))
  })

  it("rejects invalid module names", () => {
    assert.isTrue(
      failuresOf([{ ...empty, name: "Bad-Name" }]).some((failure) =>
        failure.includes("must match"),
      ),
    )
  })

  it("accepts an extension only within the versions of tumaata that it names", () => {
    const against = (product: string, from = "0.5.0", before = "0.7.0") =>
      validateModuleRegistry(
        [
          {
            ...empty,
            layer: "extensions",
            name: "royalty",
            release: { version: "2.1.0", tumaata: { from, before } },
          },
        ],
        product,
      )

    assert.deepStrictEqual(against("0.5.0"), [])
    assert.deepStrictEqual(against("0.6.10"), [])
    assert.match(against("0.4.9")[0] ?? "", /royalty 2\.1\.0 fits tumaata 0\.5\.0/)
    assert.lengthOf(against("0.7.0"), 1)
    assert.lengthOf(against("0.10.0"), 1)
    assert.match(against("0.5.0", "0.7.0", "0.5.0")[0] ?? "", /must name/)
    assert.match(against("0.5.0", "0.5", "1")[0] ?? "", /must name/)
  })

  it("rejects a feature with a foreign name or days in the wrong order", () => {
    const text = { id: "Uji", en: "Test" }

    const feature = (id: string, deliveredOn: string, onForAllFrom: string) =>
      failuresOf([
        {
          ...empty,
          name: "orders",
          features: [{ id, title: text, change: text, deliveredOn, onForAllFrom }],
        },
      ])

    assert.deepStrictEqual(feature("orders.split", "2027-02-01", "2027-08-01"), [])
    assert.lengthOf(feature("mail.split", "2027-02-01", "2027-08-01"), 1)
    assert.lengthOf(feature("orders.split", "2027-08-01", "2027-08-01"), 1)
    assert.lengthOf(feature("orders.split", "2027-02-30", "2027-08-01"), 1)
  })

  it("takes the additions of an extension under its own name, and none of the core", () => {
    const royalty = defineModule({
      ...empty,
      layer: "extensions",
      name: "royalty",
      capabilities: { read: "royalty.statement.read" },
      release: { version: "1.0.0", tumaata: { from: "0.0.0", before: "99.0.0" } },
      adds: {
        capabilityLimits: { "royalty.statement.read": ["legal_entity"] },
        roles: [
          { key: "royalty_clerk", scope: "legal_entity", versions: [["royalty.statement.read"]] },
        ],
      },
    })

    const withLimits = (
      capabilityLimits: NonNullable<ModuleManifest["adds"]>["capabilityLimits"],
    ) => failuresOf([{ ...royalty, adds: { ...royalty.adds, capabilityLimits } }])

    assert.deepStrictEqual(failuresOf([royalty]), [])

    assert.match(failuresOf([{ ...empty, name: "royalty", adds: {} }])[0] ?? "", /is part of/)
    assert.match(withLimits({ "royalty.other.read": ["legal_entity"] })[0] ?? "", /undeclared/)
    assert.match(withLimits({ "royalty.statement.read": ["warehouse"] })[0] ?? "", /legal entity/)

    const offering = (...applicationChanges: ReadonlyArray<string>) =>
      failuresOf([{ ...royalty, adds: { applicationChanges } }])

    assert.deepStrictEqual(offering("royalty.statement.read"), [])
    assert.match(offering("royalty.statement.pay")[0] ?? "", /offers undeclared/)

    const clerk = { key: "clerk", scope: "tenant", versions: [[]] } as const
    assert.match(
      failuresOf([{ ...royalty, adds: { roles: [clerk] } }])[0] ?? "",
      /royalty_some_name/,
    )

    assert.match(
      failuresOf([
        { ...empty, layer: "extensions", name: "a", adds: { roles: [clerk] } },
        { ...empty, layer: "extensions", name: "b", adds: { roles: [clerk] } },
      ])[0] ?? "",
      /role clerk is declared by both a and b/,
    )
  })
})
