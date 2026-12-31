import * as Schema from "effect/Schema"

import {
  type DocumentContract,
  type DocumentData,
  type FormFrame,
  familiesOf,
  imagesOf,
  type LocalizedText,
  resolveTemplate,
  standardTemplate,
  sumDecimals,
} from "../../../../framework/foundation/document-template/mod.ts"
import type { DocumentLayout } from "../../../../framework/foundation/mod.ts"
import type { DocumentTemplatePoint } from "../../../../framework/modules/module/mod.ts"
import { addressData, addressField } from "../../party/mod.ts"
import { BillingCapabilities } from "./capabilities.ts"
import type { InvoiceDocumentPayload, InvoiceDocumentSnapshot } from "./document.ts"

/** The form of a customer invoice: what a template may name, and the one it starts from (ADR-0235). */

type Payload = typeof InvoiceDocumentPayload.Type

/** The facts an issued invoice keeps, by the names released below. */
export const customerInvoiceData = (
  payload: Omit<Payload, "legalEntityId" | "partyId">,
): DocumentData => ({
  number: payload.number,
  invoiceDate: payload.invoiceDate,
  dueDate: payload.originalTerms?.dueDate ?? null,
  paymentTerms: payload.originalTerms?.name ?? null,
  currency: payload.currency ?? "",
  issuer: { name: payload.issuerName },
  customer: {
    name: payload.customerName,
    address: addressData(payload.billingAddress ?? null),
  },
  lines: payload.lines.map((line, index) => ({
    position: index + 1,
    description: line.description,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    netAmount: line.netAmount,
    taxAmount: line.taxAmount,
  })),
  subtotal: payload.subtotal,
  taxTotal: payload.taxTotal,
  total: payload.total,
})

const goods = [
  "Kertas HVS A4 80 gram",
  "Tinta printer hitam",
  "Map arsip folio",
  "Jasa antar barang",
  "Buku kas dua lajur",
]

/** An invented invoice with this many lines. */
const sample = (lines: number, describe = (index: number) => goods[index % goods.length]!) => {
  const priced = Array.from({ length: lines }, (_, index) => {
    const quantity = (index % 7) + 1
    const net = BigInt(quantity) * BigInt(45_000 + (index % 9) * 12_500)

    return {
      description: describe(index),
      quantity: String(quantity),
      unitPrice: `${45_000 + (index % 9) * 12_500}.00`,
      netAmount: `${net}.00`,
      taxAmount: `${(net * 11n) / 100n}.00`,
    }
  })

  const subtotal = sumDecimals(priced.map((line) => line.netAmount))
  const taxTotal = sumDecimals(priced.map((line) => line.taxAmount))

  return customerInvoiceData({
    number: "INV/2026/000123",
    invoiceDate: "2026-12-25",
    issuerName: "PT Contoh Penjual",
    customerName: "CV Contoh Pelanggan",
    currency: "IDR",
    billingAddress: {
      id: "018f5000-0000-7000-8000-000000000001",
      line1: "Jalan Contoh No. 12",
      line2: "Lantai 3",
      city: "Bandung",
      region: "Jawa Barat",
      postalCode: "40111",
      countryCode: "ID",
    },
    originalTerms: {
      termId: null,
      name: "30 hari",
      netDays: 30,
      source: "order",
      dueDate: "2027-01-24",
    },
    subtotal,
    taxTotal,
    total: sumDecimals([subtotal, taxTotal]),
    lines: priced,
  })
}

const labels = {
  number: { id: "Nomor faktur", en: "Invoice number" },
  invoiceDate: { id: "Tanggal faktur", en: "Invoice date" },
  dueDate: { id: "Jatuh tempo", en: "Due date" },
  paymentTerms: { id: "Syarat bayar", en: "Payment terms" },
  position: { id: "No", en: "No" },
  description: { id: "Uraian", en: "Description" },
  quantity: { id: "Jumlah", en: "Quantity" },
  unitPrice: { id: "Harga satuan", en: "Unit price" },
  netAmount: { id: "Nilai", en: "Amount" },
  taxAmount: { id: "Pajak", en: "Tax" },
  subtotal: { id: "Subtotal", en: "Subtotal" },
  taxTotal: { id: "Total pajak", en: "Total tax" },
  total: { id: "Total tagihan", en: "Amount due" },
} as const satisfies Record<string, LocalizedText>

const longName =
  "Barang dengan nama yang sangat panjang untuk menguji pemenggalan baris pada kolom uraian"

export const customerInvoiceContract: DocumentContract = {
  type: "billing.customer_invoice",
  version: 1,
  label: { id: "Faktur penjualan", en: "Customer invoice" },
  title: "number",
  author: "issuer.name",
  currency: "currency",
  fields: [
    { name: "number", label: labels.number, type: "text", exact: true },
    { name: "invoiceDate", label: labels.invoiceDate, type: "date" },
    { name: "dueDate", label: labels.dueDate, type: "date", optional: true },
    { name: "paymentTerms", label: labels.paymentTerms, type: "text", optional: true },
    { name: "currency", label: { id: "Mata uang", en: "Currency" }, type: "code" },
    {
      name: "issuer",
      label: { id: "Penerbit", en: "Issuer" },
      type: "group",
      fields: [{ name: "name", label: { id: "Nama", en: "Name" }, type: "text" }],
    },
    {
      name: "customer",
      label: { id: "Pelanggan", en: "Customer" },
      type: "group",
      fields: [{ name: "name", label: { id: "Nama", en: "Name" }, type: "text" }, addressField],
    },
    {
      name: "lines",
      label: { id: "Baris faktur", en: "Invoice lines" },
      type: "list",
      fields: [
        { name: "position", label: labels.position, type: "number" },
        { name: "description", label: labels.description, type: "text" },
        { name: "quantity", label: labels.quantity, type: "number" },
        { name: "unitPrice", label: labels.unitPrice, type: "money" },
        { name: "netAmount", label: labels.netAmount, type: "money" },
        { name: "taxAmount", label: labels.taxAmount, type: "money" },
      ],
    },
    { name: "subtotal", label: labels.subtotal, type: "money" },
    { name: "taxTotal", label: labels.taxTotal, type: "money" },
    { name: "total", label: labels.total, type: "money" },
  ],
  samples: [
    { name: "short", label: { id: "Pendek", en: "Short" }, data: sample(3) },
    { name: "long", label: { id: "Panjang", en: "Long" }, data: sample(64) },
    {
      name: "wide",
      label: { id: "Teks panjang", en: "Long text" },
      data: sample(5, () => longName),
    },
  ],
}

/** Where the parts of an invoice stand (ADR-0237). */
const customerInvoiceFrame: FormFrame = {
  title: { id: "FAKTUR", en: "INVOICE" },
  language: "id",
  sender: "issuer.name",
  receiver: {
    label: { id: "Ditagihkan kepada", en: "Bill to" },
    name: "customer.name",
    address: "customer.address.text",
  },
  facts: [
    { field: "invoiceDate" },
    { field: "dueDate" },
    { field: "paymentTerms" },
    { field: "currency", spare: true },
  ],
  lines: {
    list: "lines",
    carry: "netAmount",
    columns: [
      { field: "position", width: 10 },
      { field: "description", width: null },
      { field: "quantity", width: 18 },
      { field: "unitPrice", width: 28 },
      { field: "netAmount", width: 28 },
      { field: "taxAmount", width: 28 },
    ],
  },
  totals: ["subtotal", "taxTotal", "total"],
  inWords: "total",
  signatures: [{ role: { id: "Hormat kami", en: "Sincerely" }, party: "sender" }],
}

const standardInvoice = standardTemplate(customerInvoiceContract, customerInvoiceFrame)

/** One invoice laid out in a form, and which form it is. */
export interface InvoiceForm {
  readonly templateId: string
  readonly templateVersion: number
  readonly layout: DocumentLayout
}

/**
 * The form of an invoice whose company published none (ADR-0287). A change of the standard form or its
 * frame that shows on paper raises the version.
 */
export const standardInvoiceForm = (
  snapshot: typeof InvoiceDocumentSnapshot.Type,
  accent?: string,
): InvoiceForm => ({
  templateId: "invoice-default",
  templateVersion: 1,
  layout: {
    document: Schema.decodeUnknownSync(Schema.Json)(
      resolveTemplate(
        customerInvoiceContract,
        standardInvoice,
        customerInvoiceData(snapshot.payload),
        accent === undefined ? {} : { accent },
      ),
    ),
    identity: snapshot.source.id,
    issuedAt: snapshot.capturedAt,
    fonts: [...familiesOf(standardInvoice)],
    images: [...imagesOf(standardInvoice)],
  },
})

export const customerInvoiceTemplates: DocumentTemplatePoint = {
  kind: "document-template",
  documentType: "billing.customer_invoice",
  contract: customerInvoiceContract,
  frame: customerInvoiceFrame,
  read: BillingCapabilities.documentRead,
  design: BillingCapabilities.documentTemplateDesign,
  publish: BillingCapabilities.documentTemplatePublish,
  starters: [
    {
      name: { id: "Faktur standar", en: "Standard invoice" },
      template: standardInvoice,
    },
  ],
}
