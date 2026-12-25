import { assert, describe, it } from "@effect/vitest"

import { coretaxXml } from "../src/coretax-xml.ts"
import { assessTaxInvoice, type TaxInvoiceFacts } from "../src/tax-invoice-rules.ts"

const place = "0012345678901000000001"

const facts: TaxInvoiceFacts = {
  number: "INV/2026/00001",
  date: "2026-12-20",
  fromPreviousSystem: false,
  advanceReceived: false,
  credited: false,
  deliveredOn: [],
  lines: [
    {
      name: "Baut <M8> & mur",
      quantity: "10",
      unitPrice: "1500.50",
      netAmount: "15005.00",
      tax: "1650.55",
      rate: "11.0000",
      product: { service: false, unitCode: "UM.0021" },
    },
  ],
  buyer: {
    name: "PT Pembeli",
    person: false,
    address: "Jl. Muka 1, Jakarta",
    identifiers: [{ scheme: "NPWP", value: "09.876.543.2-109.000" }],
    places: ["0098765432109000000003"],
  },
  sellerPlace: place,
}

const [line] = facts.lines

const withLine = (change: Partial<NonNullable<typeof line>>): TaxInvoiceFacts => ({
  ...facts,
  lines: [{ ...line!, ...change }],
})

const withBuyer = (change: Partial<TaxInvoiceFacts["buyer"]>): TaxInvoiceFacts => ({
  ...facts,
  buyer: { ...facts.buyer, ...change },
})

const problemsOf = (changed: TaxInvoiceFacts) => assessTaxInvoice(changed).problems

const nik = [{ scheme: "NIK", value: "3171011503900001" }]

describe("Indonesian tax invoices", () => {
  it("writes the file that Coretax imports, with 11/12 of the price as the base of code 04", () => {
    const { invoice, problems, transactionCode } = assessTaxInvoice(facts)

    assert.deepStrictEqual([problems, transactionCode], [[], "04"])
    assert.strictEqual(
      coretaxXml(place.slice(0, 16), [invoice!]),
      `<?xml version="1.0" encoding="utf-8" ?>
<TaxInvoiceBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="TaxInvoice.xsd">
<TIN>0012345678901000</TIN>
<ListOfTaxInvoice>
<TaxInvoice>
<TaxInvoiceDate>2026-12-20</TaxInvoiceDate>
<TaxInvoiceOpt>Normal</TaxInvoiceOpt>
<TrxCode>04</TrxCode>
<AddInfo/>
<CustomDoc/>
<CustomDocMonthYear/>
<RefDesc>INV/2026/00001</RefDesc>
<FacilityStamp/>
<SellerIDTKU>0012345678901000000001</SellerIDTKU>
<BuyerTin>0098765432109000</BuyerTin>
<BuyerDocument>TIN</BuyerDocument>
<BuyerCountry>IDN</BuyerCountry>
<BuyerDocumentNumber/>
<BuyerName>PT Pembeli</BuyerName>
<BuyerAdress>Jl. Muka 1, Jakarta</BuyerAdress>
<BuyerEmail/>
<BuyerIDTKU>0098765432109000000003</BuyerIDTKU>
<ListOfGoodService>
<GoodService>
<Opt>A</Opt>
<Code>000000</Code>
<Name>Baut &lt;M8&gt; &amp; mur</Name>
<Unit>UM.0021</Unit>
<Price>1500.50</Price>
<Qty>10</Qty>
<TotalDiscount>0</TotalDiscount>
<TaxBase>15005</TaxBase>
<OtherTaxBase>13754.58</OtherTaxBase>
<VATRate>12</VATRate>
<VAT>1650.55</VAT>
<STLGRate>0</STLGRate>
<STLG>0</STLG>
</GoodService>
</ListOfGoodService>
</TaxInvoice>
</ListOfTaxInvoice>
</TaxInvoiceBulk>
`,
    )
  })

  it("takes the whole price as the base of code 01", () => {
    const { invoice, transactionCode } = assessTaxInvoice(
      withLine({ rate: "12.0000", tax: "1800.60" }),
    )

    assert.strictEqual(transactionCode, "01")
    assert.strictEqual(invoice?.lines[0]?.otherTaxBase, "15005.00")
  })

  it("names a person by the NIK, and needs the address then", () => {
    const person = { person: true, identifiers: nik, places: [] }
    const { invoice } = assessTaxInvoice(withBuyer(person))

    assert.deepStrictEqual(
      [invoice?.buyer.taxNumber, invoice?.buyer.documentNumber, invoice?.buyer.place],
      ["0000000000000000", "3171011503900001", "000000"],
    )
    assert.deepStrictEqual(problemsOf(withBuyer({ ...person, address: "" })), [
      "buyer-address-missing",
    ])
    assert.deepStrictEqual(problemsOf(withBuyer({ identifiers: nik })), [
      "buyer-without-tax-number",
    ])
  })

  // [LID-FILE-1] ADR-0206
  it("says everything that keeps an invoice out of a file", () => {
    const other = "0098765432109000000004"

    const cases: ReadonlyArray<readonly [TaxInvoiceFacts, ReadonlyArray<string>]> = [
      [withLine({ rate: null, tax: "0.00" }), ["untaxed-line"]],
      [withLine({ rate: "10.0000" }), ["rate-not-supported"]],
      [withLine({ tax: "1651.55" }), ["tax-differs"]],
      [withLine({ tax: "1651.54" }), []],
      [withLine({ product: null }), ["line-without-product"]],
      [withLine({ product: { service: false, unitCode: null } }), ["unit-without-code"]],
      [
        { ...facts, lines: [line!, { ...line!, rate: "12.0000", tax: "1800.60" }] },
        ["mixed-rates"],
      ],
      [withBuyer({ places: [] }), ["buyer-place-missing"]],
      [withBuyer({ places: [...facts.buyer.places, other] }), ["buyer-place-unclear"]],
      [
        { ...facts, fromPreviousSystem: true, advanceReceived: true, credited: true },
        ["from-previous-system", "advance-received", "credited"],
      ],
      [{ ...facts, deliveredOn: ["2026-12-01", "2026-12-20"] }, []],
      [{ ...facts, deliveredOn: ["2026-11-30", "2026-12-20"] }, ["delivered-in-another-month"]],
      [{ ...facts, sellerPlace: null }, ["seller-place-not-valid"]],
    ]

    for (const [changed, problems] of cases) assert.deepStrictEqual(problemsOf(changed), problems)
  })
})
