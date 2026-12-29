import { assert, describe, it } from "@effect/vitest"

import { analyzeFields, compareWithBaseline } from "../../tooling/typed-fields.ts"

const path = "apps/web/src/features/sales/example.tsx"
const check = (source: string) => analyzeFields({ path, source: `const a = ${source}` })

describe("typed fields", () => {
  it("refuses a plain box for typed data", () => {
    for (const [source, needed] of [
      ['<Input aria-label="Tanggal faktur" />', "a date field"],
      ['<TextField label="Jatuh tempo" />', "a date field"],
      ['<Input name="from" type="date" />', "a date field"],
      ['<Input name={key} type={kind === "date" ? "date" : "text"} />', "a date field"],
      ['<Input label="Harga satuan" />', "MoneyField"],
      ['<input name="unitPrice" type="text" />', "MoneyField"],
      ["<Input name={`quantity-${index}`} />", "QuantityField"],
      ['<Input label="NPWP" />', "a tax number field"],
      ['<Input label="Tax rate" />', "a rate field"],
      ['<Input label="Discount %" />', "a rate field"],
      ['<Input label="Customer" />', "a field that picks the record"],
      ['<Input name="legalEntityId" />', "a field that picks the record"],
      ['<Input label={t("unitPrice")} />', "MoneyField"],
    ] as const) {
      const [failure, ...rest] = check(source)

      assert.lengthOf(rest, 0, source)
      assert.isTrue(failure?.endsWith(` needs ${needed}`), `${source}: ${failure}`)
    }
  })

  it("reads the label of the field around the box", () => {
    assert.deepStrictEqual(
      check('<FormField label="Due date">{(props) => <Input {...props} />}</FormField>'),
      [`${path}: "Due date" needs a date field`],
    )
  })

  it("accepts names, free text, other types, and typed fields", () => {
    for (const source of [
      '<Input label="Customer name" />',
      '<Input label="Alasan perubahan harga" />',
      '<Input name="supplierReference" />',
      '<Input name="idempotencyKey" />',
      '<Input type="search" label="Customer" />',
      '<input type="checkbox" name="price" />',
      '<MoneyField label="Unit price" />',
      '<FormField label="Unit price">{() => <Select />}</FormField>',
    ]) {
      assert.deepStrictEqual(check(source), [], source)
    }
  })

  it("leaves the UI library, stories, and other packages alone", () => {
    const source = 'const a = <input name="unitPrice" />'

    for (const other of [
      "apps/web/src/ui/primitives/money-field.tsx",
      "apps/web/src/features/sales/sales.stories.tsx",
      "erp/modules/sales/src/example.tsx",
    ]) {
      assert.deepStrictEqual(analyzeFields({ path: other, source }), [], other)
    }
  })

  it("lets the baseline only become shorter", () => {
    assert.deepStrictEqual(compareWithBaseline(["a", "a", "b"], ["a", "c"]), {
      added: ["a", "b"],
      fixed: ["c"],
    })
    assert.deepStrictEqual(compareWithBaseline(["a", "a"], ["a", "a"]), { added: [], fixed: [] })
  })
})
