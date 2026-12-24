import type { PrintedPurchaseOrder } from "../../procurement/mod.ts"
import { escapeHtml } from "./html.ts"

const words = {
  id: {
    subject: (number: string, issuer: string) => `Pesanan pembelian ${number} dari ${issuer}`,
    greeting: (supplier: string) => `Kepada ${supplier},`,
    intro: (number: string, date: string) =>
      `Berikut pesanan pembelian ${number} yang kami konfirmasi pada ${date}.`,
    columns: ["No.", "Produk", "Jumlah", "Harga satuan", "Jumlah harga"],
    total: "Total sebelum pajak",
    tax: "Perkiraan pajak",
    grandTotal: "Perkiraan total",
    note: "Pajak di atas adalah perkiraan. Pajak yang berlaku mengikuti tagihan Anda.",
    group: ".",
    decimal: ",",
    locale: "id-ID",
  },
  en: {
    subject: (number: string, issuer: string) => `Purchase order ${number} from ${issuer}`,
    greeting: (supplier: string) => `To ${supplier},`,
    intro: (number: string, date: string) =>
      `This is purchase order ${number}, which we confirmed on ${date}.`,
    columns: ["No.", "Product", "Quantity", "Unit price", "Amount"],
    total: "Total before tax",
    tax: "Estimated tax",
    grandTotal: "Estimated total",
    note: "The tax above is an estimate. The tax that applies follows your bill.",
    group: ",",
    decimal: ".",
    locale: "en-GB",
  },
} as const

type Words = (typeof words)[keyof typeof words]

/** Written from the decimal text, so no digit passes through a float. */
const decimal = (value: string, { group, decimal }: Words, digits: number) => {
  const [whole = "0", fraction = ""] = value.split(".")
  const kept = fraction.replace(/0+$/, "").padEnd(digits, "0")
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, group)

  return kept === "" ? grouped : `${grouped}${decimal}${kept}`
}

/** A fact of a confirmed order's snapshot, which always has it. */
const recorded = (value: string | number | null) => (value === null ? "-" : String(value))

/**
 * The e-mail of a confirmed purchase order, in the supplier's language or Indonesian (ADR-0189).
 * The same order gives the same text, so a person can review it before it is stored.
 */
export const purchaseOrderEmail = (order: PrintedPurchaseOrder, timeZone: string) => {
  const text = words[order.documentLanguage ?? "id"]
  const number = recorded(order.number)

  const money = (value: string | null) =>
    value === null ? "-" : `${recorded(order.currency)} ${decimal(value, text, 2)}`

  const date = new Intl.DateTimeFormat(text.locale, {
    dateStyle: "long",
    timeZone,
  }).format(new Date(order.confirmedAt ?? order.asOf))

  // A header line cannot hold a control character, which a company name could contain.
  const subject = text.subject(number, order.issuer?.name ?? "-").replace(/\p{Cc}+/gu, " ")
  const greeting = text.greeting(order.supplier.name)
  const intro = text.intro(number, date)

  const rows = order.lines.map((line) => [
    recorded(line.position),
    `${recorded(line.productCode)} ${recorded(line.productName)}`,
    `${decimal(line.quantity, text, 0)} ${recorded(line.unitOfMeasure)}`,
    money(line.unitPrice),
    money(line.netAmount),
  ])

  const totals = [
    [text.total, money(order.total)],
    [text.tax, money(order.taxTotal)],
    [text.grandTotal, money(order.grandTotal)],
  ] as const

  const cells = (tag: "th" | "td", values: ReadonlyArray<string>) =>
    `<tr>${values.map((value) => `<${tag}>${escapeHtml(value)}</${tag}>`).join("")}</tr>`

  return {
    subject,
    html: [
      `<h1>${escapeHtml(subject)}</h1>`,
      ...[greeting, intro].map((line) => `<p>${escapeHtml(line)}</p>`),
      `<table><thead>${cells("th", text.columns)}</thead>`,
      `<tbody>${rows.map((row) => cells("td", row)).join("")}</tbody></table>`,
      ...totals.map(([label, value]) => `<p>${label}: ${escapeHtml(value)}</p>`),
      `<p>${text.note}</p>`,
    ].join(""),
    text: [
      subject,
      greeting,
      intro,
      [text.columns, ...rows].map((row) => row.join(" | ")).join("\n"),
      totals.map(([label, value]) => `${label}: ${value}`).join("\n"),
      text.note,
    ].join("\n\n"),
  }
}
