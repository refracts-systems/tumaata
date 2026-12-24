import { assert, it } from "@effect/vitest"

import type { CustomFieldDefinition } from "./contract.ts"
import { customFieldsJsonSchema } from "./json-schema.ts"

const field = (change: Partial<CustomFieldDefinition>): CustomFieldDefinition => ({
  id: "018f2000-0000-7000-8000-0000000000d1",
  tenantId: "018f2000-0000-7000-8000-0000000000d2",
  documentType: "sales.customer",
  key: "field",
  label: "Field",
  kind: "text",
  required: true,
  choices: null,
  options: null,
  referenceTarget: null,
  many: false,
  position: 0,
  ...change,
})

const properties = (...definitions: ReadonlyArray<CustomFieldDefinition>) =>
  customFieldsJsonSchema("sales.customer", definitions).properties

it("leaves out a retired option and names what a reference points at", () => {
  assert.deepStrictEqual(
    properties(
      field({
        key: "tier",
        kind: "choice",
        options: [
          { code: "a", label: "Emas", retired: false },
          { code: "b", label: "Lama", retired: true },
        ],
      }),
      field({ key: "owner", kind: "reference", referenceTarget: "party.party" }),
      field({ key: "usual", kind: "reference", referenceTarget: "product.product", many: true }),
    ),
    {
      tier: { title: "Field", description: "Required.", oneOf: [{ const: "a", title: "Emas" }] },
      owner: {
        title: "Field",
        description: "The id of an active party.party document. Required.",
        type: "string",
        format: "uuid",
      },
      usual: {
        title: "Field",
        description: "The ids of active product.product documents. Required.",
        type: "array",
        items: { type: "string", format: "uuid" },
        minItems: 1,
        maxItems: 20,
        uniqueItems: true,
      },
    },
  )
})

it("describes numbers as text, like the values travel", () => {
  const { amount, since, active } = properties(
    field({ key: "amount", kind: "number" }),
    field({ key: "since", kind: "date" }),
    field({ key: "active", kind: "boolean", required: false }),
  )

  assert.include(amount, { type: "string" })
  assert.include(since, { type: "string", format: "date" })
  assert.deepStrictEqual(active, {
    anyOf: [{ title: "Field", description: "Null clears it.", type: "boolean" }, { type: "null" }],
  })
})
