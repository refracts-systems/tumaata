/**
 * The import file of Coretax for output tax invoices, as in the tax authority's sample for template
 * v1.4 (ADR-0206). Names and order are theirs, also `BuyerAdress`.
 */
export interface CoretaxLine {
  /** A is goods, B is a service. */
  readonly kind: "A" | "B"
  readonly name: string
  readonly unit: string
  readonly price: string
  readonly quantity: string
  readonly taxBase: string
  readonly otherTaxBase: string
  readonly rate: string
  readonly tax: string
}

export interface CoretaxInvoice {
  readonly date: string
  readonly transactionCode: string
  readonly reference: string
  readonly sellerPlace: string
  readonly buyer: {
    readonly taxNumber: string
    readonly document: "TIN" | "National ID"
    readonly documentNumber: string
    readonly name: string
    readonly address: string
    readonly place: string
  }
  readonly lines: ReadonlyArray<CoretaxLine>
}

/** XML 1.0 has no way to write most control characters, not even escaped. */
const writable = (character: string) =>
  (character >= " " && character < "\ufffe") || ["\t", "\n", "\r"].includes(character)

const escaped = (value: string) =>
  [...value]
    .filter(writable)
    .join("")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\r", "&#13;")

const element = (name: string, value = "") =>
  value === "" ? `<${name}/>` : `<${name}>${escaped(value)}</${name}>`

/** `1500.00` is written as `1500`. */
const amount = (value: string) => value.replace(/\.0+$/, "")

const lineElements = (line: CoretaxLine) => [
  "<GoodService>",
  element("Opt", line.kind),
  element("Code", "000000"),
  element("Name", line.name),
  element("Unit", line.unit),
  element("Price", amount(line.price)),
  element("Qty", line.quantity),
  element("TotalDiscount", "0"),
  element("TaxBase", amount(line.taxBase)),
  element("OtherTaxBase", amount(line.otherTaxBase)),
  element("VATRate", line.rate),
  element("VAT", amount(line.tax)),
  element("STLGRate", "0"),
  element("STLG", "0"),
  "</GoodService>",
]

const invoiceElements = ({ buyer, ...invoice }: CoretaxInvoice) => [
  "<TaxInvoice>",
  element("TaxInvoiceDate", invoice.date),
  element("TaxInvoiceOpt", "Normal"),
  element("TrxCode", invoice.transactionCode),
  element("AddInfo"),
  element("CustomDoc"),
  element("CustomDocMonthYear"),
  element("RefDesc", invoice.reference),
  element("FacilityStamp"),
  element("SellerIDTKU", invoice.sellerPlace),
  element("BuyerTin", buyer.taxNumber),
  element("BuyerDocument", buyer.document),
  element("BuyerCountry", "IDN"),
  element("BuyerDocumentNumber", buyer.documentNumber),
  element("BuyerName", buyer.name),
  element("BuyerAdress", buyer.address),
  element("BuyerEmail"),
  element("BuyerIDTKU", buyer.place),
  "<ListOfGoodService>",
  ...invoice.lines.flatMap(lineElements),
  "</ListOfGoodService>",
  "</TaxInvoice>",
]

export const coretaxXml = (sellerTaxNumber: string, invoices: ReadonlyArray<CoretaxInvoice>) =>
  [
    '<?xml version="1.0" encoding="utf-8" ?>',
    '<TaxInvoiceBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="TaxInvoice.xsd">',
    element("TIN", sellerTaxNumber),
    "<ListOfTaxInvoice>",
    ...invoices.flatMap(invoiceElements),
    "</ListOfTaxInvoice>",
    "</TaxInvoiceBulk>",
    "",
  ].join("\n")
