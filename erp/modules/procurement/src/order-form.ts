import {
  amountFormat,
  type DocumentContract,
  type DocumentData,
  type DocumentField,
  type LocalizedText,
  standardTemplate,
  sumDecimals,
} from "../../../../framework/foundation/document-template/mod.ts"
import type { DocumentTemplatePoint } from "../../../../framework/modules/module/mod.ts"
import { addressData, addressField, identifiersData, identifiersField } from "../../party/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"
import type { DocumentParty } from "./document.ts"
import type { PurchaseOrderFacts } from "./documents-contract.ts"

/** The form of a purchase order: what a template may name, and the one it starts from (ADR-0235). */

type OrderFacts = Pick<
  PurchaseOrderFacts,
  | "status"
  | "asOf"
  | "number"
  | "confirmedAt"
  | "currency"
  | "documentLanguage"
  | "issuer"
  | "supplier"
  | "total"
  | "taxTotal"
  | "grandTotal"
> & {
  readonly lines: ReadonlyArray<
    Omit<PurchaseOrderFacts["lines"][number], "id" | "productId" | "taxCodeId">
  >
}

const partyData = (party: DocumentParty): DocumentData => ({
  name: party.name,
  address: addressData(party.billingAddress),
  identifiers: identifiersData(party.identifiers),
})

/** The facts a purchase order prints, by the names released below. */
export const purchaseOrderData = (order: OrderFacts): DocumentData => ({
  number: order.number,
  status: order.status,
  date: order.confirmedAt ?? order.asOf,
  currency: order.currency ?? "",
  language: order.documentLanguage,
  issuer: order.issuer === null ? null : partyData(order.issuer),
  supplier: partyData(order.supplier),
  lines: order.lines.map((line) => ({
    position: line.position,
    productCode: line.productCode,
    productName: line.productName,
    description: line.description,
    quantity: line.quantity,
    unit: line.unitOfMeasure,
    unitPrice: line.unitPrice,
    netAmount: line.netAmount,
    taxRate: line.taxRate,
    taxAmount: line.taxAmount,
  })),
  total: order.total,
  taxTotal: order.taxTotal,
  grandTotal: order.grandTotal,
})

/**
 * What an order that is not the issued one prints over every page, so that nobody takes it for the
 * official document (ADR-0188 decision 13).
 */
export const purchaseOrderMark = ({
  source,
  status,
}: Pick<PurchaseOrderFacts, "source" | "status">): LocalizedText | undefined => {
  if (source === "draft") return { id: "DRAF", en: "DRAFT" }

  if (status === "cancelled") return { id: "DIBATALKAN", en: "CANCELLED" }

  return source === "unofficial" ? { id: "TIDAK RESMI", en: "UNOFFICIAL" } : undefined
}

const products = [
  ["PLT-02", "Pelat baja 2 mm", "lembar"],
  ["BLT-M8", "Baut M8 x 30", "kotak"],
  ["CAT-01", "Cat dasar abu-abu", "kaleng"],
  ["KBL-15", "Kabel tembaga 1,5 mm", "rol"],
] as const

const exampleParty = (name: string, city: string, value: string): DocumentParty => ({
  name,
  billingAddress: {
    id: "018f5000-0000-7000-8000-000000000001",
    line1: "Jalan Contoh Industri No. 8",
    line2: null,
    city,
    region: "Jawa Barat",
    postalCode: "17530",
    countryCode: "ID",
  },
  identifiers: [{ provider: "example", scheme: "NPWP", scope: "ID", legalEntityId: null, value }],
})

/** An invented order with this many lines. */
const sample = (lines: number, note: string | null = null) => {
  const priced = Array.from({ length: lines }, (_, index) => {
    const [productCode, productName, unitOfMeasure] = products[index % products.length]!
    const price = 32_500 + (index % 11) * 7_250
    const net = BigInt((index % 12) + 1) * BigInt(price)

    return {
      position: index + 1,
      productCode,
      productName,
      unitOfMeasure,
      description: index % 3 === 0 ? note : null,
      quantity: String((index % 12) + 1),
      unitPrice: `${price}.00`,
      netAmount: `${net}.00`,
      taxRate: "11.0000",
      taxAmount: `${(net * 11n) / 100n}.00`,
    }
  })

  const total = sumDecimals(priced.map((line) => line.netAmount))
  const taxTotal = sumDecimals(priced.map((line) => line.taxAmount))

  return purchaseOrderData({
    status: "confirmed",
    asOf: "2026-12-25T03:00:00.000Z",
    number: "PO/2026/000045",
    confirmedAt: "2026-12-25T03:00:00.000Z",
    currency: "IDR",
    documentLanguage: "id",
    issuer: exampleParty("PT Contoh Pembeli", "Bekasi", "0000000000000001"),
    supplier: exampleParty("CV Contoh Pemasok", "Karawang", "0000000000000002"),
    total,
    taxTotal,
    grandTotal: sumDecimals([total, taxTotal]),
    lines: priced,
  })
}

const labels = {
  number: { id: "Nomor pesanan", en: "Order number" },
  date: { id: "Tanggal", en: "Date" },
  position: { id: "No", en: "No" },
  productCode: { id: "Kode", en: "Code" },
  productName: { id: "Barang", en: "Item" },
  description: { id: "Keterangan", en: "Description" },
  quantity: { id: "Jumlah", en: "Quantity" },
  unit: { id: "Satuan", en: "Unit" },
  unitPrice: { id: "Harga satuan", en: "Unit price" },
  netAmount: { id: "Nilai", en: "Amount" },
  taxRate: { id: "Tarif pajak (%)", en: "Tax rate (%)" },
  taxAmount: { id: "Pajak", en: "Tax" },
  total: { id: "Sebelum pajak", en: "Before tax" },
  taxTotal: { id: "Perkiraan pajak", en: "Estimated tax" },
  grandTotal: { id: "Total", en: "Total" },
} as const satisfies Record<string, LocalizedText>

const partyField = (name: string, label: LocalizedText): DocumentField => ({
  name,
  label,
  type: "group",
  fields: [
    { name: "name", label: { id: "Nama", en: "Name" }, type: "text" },
    addressField,
    identifiersField,
  ],
})

const longNote =
  "Kirim dalam kemasan tertutup dengan label nomor pesanan di setiap kotak, dan sertakan sertifikat mutu dari pabrik"

export const purchaseOrderContract: DocumentContract = {
  type: "procurement.purchase_order",
  version: 1,
  label: { id: "Pesanan pembelian", en: "Purchase order" },
  title: "number",
  author: "issuer.name",
  currency: "currency",
  language: "language",
  fields: [
    { name: "number", label: labels.number, type: "text", optional: true },
    {
      name: "status",
      label: { id: "Status", en: "Status" },
      type: "code",
      values: ["draft", "confirmed", "cancelled"],
    },
    { name: "date", label: labels.date, type: "date" },
    { name: "currency", label: { id: "Mata uang", en: "Currency" }, type: "code" },
    {
      name: "language",
      label: { id: "Bahasa pemasok", en: "Supplier's language" },
      type: "code",
      values: ["id", "en"],
      optional: true,
    },
    partyField("issuer", { id: "Pemesan", en: "Buyer" }),
    partyField("supplier", { id: "Pemasok", en: "Supplier" }),
    {
      name: "lines",
      label: { id: "Baris pesanan", en: "Order lines" },
      type: "list",
      fields: [
        { name: "position", label: labels.position, type: "number" },
        { name: "productCode", label: labels.productCode, type: "text", optional: true },
        { name: "productName", label: labels.productName, type: "text", optional: true },
        { name: "description", label: labels.description, type: "text", optional: true },
        { name: "quantity", label: labels.quantity, type: "number" },
        { name: "unit", label: labels.unit, type: "text", optional: true },
        { name: "unitPrice", label: labels.unitPrice, type: "money" },
        { name: "netAmount", label: labels.netAmount, type: "money", optional: true },
        { name: "taxRate", label: labels.taxRate, type: "number", optional: true },
        { name: "taxAmount", label: labels.taxAmount, type: "money", optional: true },
      ],
    },
    { name: "total", label: labels.total, type: "money" },
    { name: "taxTotal", label: labels.taxTotal, type: "money", optional: true },
    { name: "grandTotal", label: labels.grandTotal, type: "money", optional: true },
  ],
  samples: [
    { name: "short", label: { id: "Pendek", en: "Short" }, data: sample(4) },
    { name: "long", label: { id: "Panjang", en: "Long" }, data: sample(80) },
    { name: "wide", label: { id: "Teks panjang", en: "Long text" }, data: sample(6, longNote) },
  ],
}

const column = (field: "position" | "productCode" | "quantity" | "unit", value: number) => ({
  header: labels[field],
  width: { unit: "mm", value } as const,
  runs: [{ field }],
})

export const purchaseOrderTemplates: DocumentTemplatePoint = {
  kind: "document-template",
  documentType: "procurement.purchase_order",
  contract: purchaseOrderContract,
  read: ProcurementCapabilities.purchaseOrderRead,
  design: ProcurementCapabilities.documentTemplateDesign,
  publish: ProcurementCapabilities.documentTemplatePublish,
  starters: [
    {
      name: { id: "Pesanan standar", en: "Standard order" },
      template: standardTemplate({
        contract: purchaseOrderContract,
        language: "party",
        title: { id: "PESANAN PEMBELIAN", en: "PURCHASE ORDER" },
        sender: "issuer.name",
        receiver: {
          label: { id: "Kepada", en: "To" },
          name: "supplier.name",
          address: "supplier.address.text",
        },
        facts: [
          { field: "date", label: labels.date },
          { field: "currency", label: { id: "Mata uang", en: "Currency" } },
        ],
        lines: {
          list: "lines",
          carry: "netAmount",
          note: "description",
          columns: [
            { ...column("position", 10), text: { align: "end" } },
            column("productCode", 20),
            {
              header: labels.productName,
              width: { unit: "share", value: 1 },
              runs: [{ field: "productName" }],
            },
            { ...column("quantity", 18), text: { align: "end" } },
            column("unit", 18),
            ...(["unitPrice", "netAmount"] as const).map((field) => ({
              header: labels[field],
              width: { unit: "mm" as const, value: 30 },
              runs: [{ field, format: amountFormat }],
              text: { align: "end" as const },
            })),
          ],
        },
        totals: (["total", "taxTotal", "grandTotal"] as const).map((field) => ({
          field,
          label: labels[field],
        })),
        inWords: "grandTotal",
        signatures: [
          { role: { id: "Dipesan oleh", en: "Ordered by" }, signer: "issuer.name" },
          { role: { id: "Diterima oleh", en: "Accepted by" }, signer: "supplier.name" },
        ],
      }),
    },
  ],
}
