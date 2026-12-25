import type { DocumentContract, DocumentData } from "../data-contract.ts"
import type { FormFrame } from "../simple.ts"
import type { FormTemplate, Stroke } from "../template.ts"

const line = (index: number): DocumentData => ({
  number: String(index),
  name:
    index % 7 === 0
      ? `Barang ${index} dengan nama panjang yang tidak muat pada satu baris saja`
      : `Barang ${index}`,
  category: index <= 20 ? "Alat tulis" : "Elektronik",
  quantity: String(index),
  price: "1250.50",
  amount: (index * 1250.5).toFixed(2),
  ...(index % 10 === 0 ? { note: "Kirim terpisah" } : undefined),
})

export const orderOf = (lines: number): DocumentData => ({
  number: "PO/2026/000001",
  date: "2026-12-25",
  currency: "IDR",
  issuer: { name: "PT Contoh Pembeli", city: "Jakarta" },
  supplier: { name: "CV Contoh Pemasok", city: "Bandung", language: "en" },
  lines: Array.from({ length: lines }, (_, index) => line(index + 1)),
  total: (((lines * (lines + 1)) / 2) * 1250.5).toFixed(2),
})

const text = { id: "Teks" }

const party = [
  { name: "name", label: text, type: "text" },
  { name: "city", label: text, type: "text" },
] as const

export const orderContract: DocumentContract = {
  type: "test.order",
  version: 1,
  label: { id: "Pesanan", en: "Order" },
  title: "number",
  author: "issuer.name",
  currency: "currency",
  language: "supplier.language",
  fields: [
    { name: "number", label: text, type: "text" },
    { name: "date", label: text, type: "date" },
    { name: "currency", label: text, type: "code" },
    { name: "issuer", label: text, type: "group", fields: party },
    {
      name: "supplier",
      label: text,
      type: "group",
      fields: [...party, { name: "language", label: text, type: "code", values: ["id", "en"] }],
    },
    {
      name: "lines",
      label: text,
      type: "list",
      fields: [
        { name: "number", label: text, type: "number" },
        { name: "name", label: text, type: "text" },
        { name: "category", label: text, type: "text" },
        { name: "quantity", label: text, type: "number" },
        { name: "price", label: text, type: "money" },
        { name: "amount", label: text, type: "money" },
        { name: "note", label: text, type: "text", optional: true },
      ],
    },
    { name: "total", label: text, type: "money" },
  ],
  samples: [
    { name: "short", label: { id: "Pendek" }, data: orderOf(3) },
    { name: "long", label: { id: "Panjang" }, data: orderOf(60) },
  ],
}

const hair: Stroke = { width: 0.4, color: "#b8b8b8", dash: "solid" }

export const orderTemplate: FormTemplate = {
  format: 1,
  contract: { type: "test.order", version: 1 },
  language: "id",
  styles: [
    { id: "title", name: "Judul", text: { size: 18, bold: true } },
    { id: "small", name: "Kecil", text: { size: 8, color: "#666666" } },
  ],
  sections: [
    {
      id: "main",
      name: "Isi",
      paper: {
        size: "A4",
        margin: { top: 20, right: 15, bottom: 22, left: 15 },
        firstTop: 22,
      },
      gap: 4,
      masters: [
        {
          id: "letterhead",
          name: "Kop surat",
          on: "first",
          children: [
            {
              id: "issuer",
              kind: "text",
              style: "title",
              at: { x: 15, y: 12, width: 120 },
              runs: [{ field: "issuer.name" }],
            },
            {
              id: "code",
              kind: "barcode",
              symbology: "qr",
              field: "number",
              wide: 22,
              high: 22,
              at: { x: 173, y: 10, width: 22 },
            },
          ],
        },
        {
          id: "footer",
          name: "Kaki",
          on: "all",
          children: [
            {
              id: "pages",
              kind: "text",
              style: "small",
              text: { align: "end" },
              at: { x: 15, y: 283, width: 180, height: 6 },
              runs: [
                { text: { id: "Halaman ", en: "Page " } },
                { page: "number" },
                { text: { id: " dari ", en: " of " } },
                { page: "total" },
              ],
            },
          ],
        },
      ],
      children: [
        {
          id: "heads",
          kind: "group",
          layout: "row",
          gap: 6,
          children: [
            {
              id: "to",
              kind: "field",
              label: { id: "Kepada", en: "To" },
              labelAt: "top",
              labelText: { size: 8 },
              field: "supplier.name",
              text: { bold: true },
            },
            {
              id: "date",
              kind: "field",
              label: { id: "Tanggal", en: "Date" },
              labelAt: "start",
              labelWidth: 20,
              field: "date",
            },
          ],
        },
        {
          id: "lines",
          kind: "table",
          list: "lines",
          header: { repeat: true, box: { fill: "#efece4" } },
          lines: { kind: "rows", stroke: hair },
          padding: { x: 1.5, y: 1.2 },
          note: [{ field: "note" }],
          columns: [
            {
              id: "c-no",
              header: { id: "No" },
              width: { unit: "mm", value: 10 },
              runs: [{ field: "number" }],
              text: { align: "end" },
            },
            {
              id: "c-name",
              header: { id: "Barang", en: "Item" },
              width: { unit: "share", value: 1 },
              runs: [{ field: "name" }],
            },
            {
              id: "c-qty",
              header: { id: "Jumlah", en: "Qty" },
              width: { unit: "mm", value: 18 },
              runs: [{ field: "quantity" }],
              text: { align: "end" },
            },
            {
              id: "c-amount",
              header: { id: "Nilai", en: "Amount" },
              width: { unit: "mm", value: 34 },
              runs: [{ field: "amount", format: { kind: "money", currency: "none", decimals: 2 } }],
              text: { align: "end" },
            },
          ],
          group: {
            field: "category",
            runs: [{ field: "category" }],
            subtotal: { label: { id: "Subtotal" }, field: "amount" },
          },
          carry: {
            field: "amount",
            forward: { id: "Dipindahkan", en: "Carried forward" },
            brought: { id: "Pindahan", en: "Brought forward" },
          },
          totals: [
            {
              label: { id: "Total" },
              field: "total",
              format: { kind: "money", currency: "symbol", decimals: 2 },
            },
          ],
        },
        {
          id: "words",
          kind: "text",
          runs: [
            { text: { id: "Terbilang: ", en: "In words: " }, bold: true },
            { field: "total", format: { kind: "words" }, italic: true },
          ],
        },
        {
          id: "sign",
          kind: "group",
          layout: "row",
          gap: 20,
          keep: true,
          above: 6,
          children: [
            {
              id: "sign-a",
              kind: "signature",
              role: [{ text: { id: "Disetujui", en: "Approved" } }],
              signer: [{ text: { id: "Manajer" } }],
              space: 18,
            },
            {
              id: "sign-b",
              kind: "signature",
              role: [{ text: { id: "Pemasok", en: "Supplier" } }],
              signer: [{ field: "supplier.name" }],
              space: 18,
            },
          ],
        },
      ],
    },
  ],
}

/** Where the owner of the order puts its fields on a simple form. */
export const orderFrame: FormFrame = {
  title: { id: "PESANAN", en: "ORDER" },
  language: "id",
  sender: "issuer.name",
  receiver: { label: { id: "Kepada" }, name: "supplier.name", address: "supplier.city" },
  facts: [{ field: "date" }, { field: "currency", spare: true }],
  lines: {
    list: "lines",
    note: "note",
    carry: "amount",
    columns: [
      { field: "number", width: 10 },
      { field: "name", width: null },
      { field: "price", width: 28 },
      { field: "amount", width: 28 },
      { field: "category", width: 24, spare: true },
    ],
  },
  totals: ["total"],
  inWords: "total",
  signatures: [{ role: { id: "Hormat kami" }, party: "sender" }],
}
