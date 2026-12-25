import { describedLine } from "../../../../framework/foundation/mod.ts"
import type { PrintedPurchaseOrder } from "../../procurement/mod.ts"
import { decimalText, letterWithTable, subjectLine } from "./email-text.ts"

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
    value === null ? "-" : `${recorded(order.currency)} ${decimalText(value, text, 2)}`

  const date = new Intl.DateTimeFormat(text.locale, {
    dateStyle: "long",
    timeZone,
  }).format(new Date(order.confirmedAt ?? order.asOf))

  const subject = subjectLine(text.subject(number, order.issuer?.name ?? "-"))

  const rows = order.lines.map((line) => [
    recorded(line.position),
    describedLine(`${recorded(line.productCode)} ${recorded(line.productName)}`, line.description),
    `${decimalText(line.quantity, text, 0)} ${recorded(line.unitOfMeasure)}`,
    money(line.unitPrice),
    money(line.netAmount),
  ])

  return letterWithTable({
    subject,
    before: [text.greeting(order.supplier.name), text.intro(number, date)],
    columns: text.columns,
    rows,
    totals: [
      [text.total, money(order.total)],
      [text.tax, money(order.taxTotal)],
      [text.grandTotal, money(order.grandTotal)],
    ],
    after: [text.note],
  })
}
