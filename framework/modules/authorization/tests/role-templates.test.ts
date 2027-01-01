import { assert, describe, it } from "@effect/vitest"

import {
  beyondWarehouseCapabilities,
  capabilitiesOf,
  CapabilityIds,
  compareWithTemplate,
  reviewItemState,
  RoleTemplates,
  SuggestedDutyPairs,
  tenantOnlyCapabilities,
} from "../mod.ts"
import { ExtensionRoleCapabilities } from "../src/extensions.gen.ts"
import { composeRoles } from "../src/role-templates.ts"

const known = new Set<string>(CapabilityIds)

describe("role templates", () => {
  it("name known capabilities, and versions that exist", () => {
    assert.strictEqual(new Set(RoleTemplates.map(({ key }) => key)).size, RoleTemplates.length)

    for (const { key, version, capabilities } of RoleTemplates) {
      for (const [id, since] of Object.entries(capabilities)) {
        assert.isTrue(known.has(id), `${key} names ${id}`)
        assert.isAtLeast(since, 1)
        assert.isAtMost(since, version)
      }
    }
  })

  it("say how far a grant of each can be limited", () => {
    for (const template of RoleTemplates) {
      const capabilities = capabilitiesOf(template)

      const narrowest =
        tenantOnlyCapabilities(capabilities).length > 0
          ? "tenant"
          : beyondWarehouseCapabilities(capabilities).length > 0
            ? "legal_entity"
            : "warehouse"

      assert.strictEqual(template.scope, narrowest, template.key)
    }
  })

  it("give no role both halves of a suggested pair", () => {
    for (const { key, capabilities } of RoleTemplates) {
      for (const pair of SuggestedDutyPairs) {
        assert.isFalse(
          capabilities[pair.first] !== undefined && capabilities[pair.second] !== undefined,
          `${key} breaks ${pair.key}`,
        )
      }
    }
  })

  it("take what an installed extension adds, which a copy from before it sees as new", () => {
    const core = {
      key: "receivables",
      version: 2,
      scope: "legal_entity" as const,
      capabilities: { "sales.order.read": 1, "sales.customer.read": 2 },
    }

    const [receivables, agent] = composeRoles(
      [core],
      [
        {
          role: "receivables",
          version: 3,
          capabilities: ["sales.order.create", "sales.order.read"],
        },
      ],
      [
        {
          key: "agent",
          scope: "tenant",
          versions: [["party.read"], ["party.create"]],
        },
      ],
    )

    assert.deepStrictEqual(receivables, {
      ...core,
      version: 3,
      capabilities: { ...core.capabilities, "sales.order.create": 3 },
    })

    assert.deepStrictEqual(
      compareWithTemplate(
        { version: 2, capabilities: ["sales.order.read", "sales.customer.read"] },
        receivables!,
      ).added,
      ["sales.order.create"],
    )

    assert.deepStrictEqual(agent, {
      key: "agent",
      version: 2,
      scope: "tenant",
      capabilities: { "party.read": 1, "party.create": 2 },
    })

    const known = new Set(RoleTemplates.map(({ key }) => key))

    for (const { role } of ExtensionRoleCapabilities) {
      assert.isTrue(known.has(role), `an extension adds to ${role}, which does not exist`)
    }
  })

  it("show what a newer version adds apart from what the tenant changed", () => {
    const template = {
      key: "example",
      version: 3,
      scope: "legal_entity" as const,
      capabilities: {
        "sales.order.read": 1,
        "sales.order.create": 1,
        "sales.order.confirm": 2,
        "sales.order.cancel": 3,
      },
    }

    const copy = { version: 2, capabilities: ["sales.order.read", "party.read"] as const }

    assert.deepStrictEqual(compareWithTemplate(copy, template), {
      added: ["sales.order.cancel"],
      without: ["sales.order.create", "sales.order.confirm"],
      extra: ["party.read"],
    })
  })
})

describe("the state of a review item", () => {
  const during = { closed: false, due: true }

  it("never shows silence as an answer", () => {
    const [ask, keep, remove] = [
      { answer: "ask" as const },
      { answer: "keep" as const },
      { answer: "remove" as const },
    ]

    assert.strictEqual(reviewItemState([], during), "waiting")
    assert.strictEqual(reviewItemState([ask], during), "asked")

    for (const ended of [
      { closed: true, due: true },
      { closed: false, due: false },
    ]) {
      assert.strictEqual(reviewItemState([], ended), "not_reviewed")
      assert.strictEqual(reviewItemState([ask], ended), "not_reviewed")
      assert.strictEqual(reviewItemState([ask, keep], ended), "kept")
      assert.strictEqual(reviewItemState([remove], ended), "removed")
    }
  })
})
