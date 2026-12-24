import { decimalText, letterWithTable, subjectLine } from "./email-text.ts"
import type { AssessedCustomer } from "./reminder-rules.ts"

const words = {
  id: {
    subjects: [
      "Pengingat pembayaran",
      "Pengingat pembayaran kedua",
      "Tunggakan yang perlu segera dibayar",
    ],
    from: "dari",
    greeting: (customer: string) => `Kepada ${customer},`,
    intros: [
      "Mungkin terlewat: faktur berikut sudah melewati jatuh tempo.",
      "Kami belum menerima pembayaran untuk faktur berikut.",
      "Faktur berikut sudah lama melewati jatuh tempo. Mohon segera dibayar, atau hubungi kami untuk membicarakannya.",
    ],
    columns: ["Faktur", "Jatuh tempo", "Lewat (hari)", "Belum dibayar"],
    total: "Total",
    credit: "Kredit Anda yang belum diperhitungkan",
    note: (date: string) =>
      `Pembayaran yang kami catat setelah ${date} belum termasuk. Abaikan e-mail ini jika Anda sudah membayar.`,
    group: ".",
    decimal: ",",
    locale: "id-ID",
  },
  en: {
    subjects: [
      "Payment reminder",
      "Second payment reminder",
      "Overdue balance that needs payment now",
    ],
    from: "from",
    greeting: (customer: string) => `To ${customer},`,
    intros: [
      "This may have been missed: these invoices are past their due date.",
      "We have not received payment for these invoices.",
      "These invoices are long past their due date. Please pay them now, or contact us to discuss them.",
    ],
    columns: ["Invoice", "Due date", "Days overdue", "Unpaid"],
    total: "Total",
    credit: "Your credit that is not deducted yet",
    note: (date: string) =>
      `Payments we recorded after ${date} are not included. Please ignore this e-mail if you have already paid.`,
    group: ",",
    decimal: ".",
    locale: "en-GB",
  },
} as const

interface ReminderLetter {
  readonly customer: AssessedCustomer
  readonly customerName: string
  readonly issuerName: string
  readonly language: keyof typeof words | null
  readonly currency: string
  readonly today: string
}

/** The reminder in the customer's language or Indonesian; its level only changes the tone. */
export const reminderEmail = (letter: ReminderLetter) => {
  const { customer, currency, today } = letter
  const text = words[letter.language ?? "id"]
  const tone = Math.max(customer.level, 1) - 1
  const money = (value: string) => `${currency} ${decimalText(value.replace("-", ""), text, 2)}`

  const day = (date: string) =>
    new Intl.DateTimeFormat(text.locale, { dateStyle: "long", timeZone: "UTC" }).format(
      new Date(`${date}T00:00:00Z`),
    )

  const credit = customer.unappliedCredit.startsWith("-")
    ? [[text.credit, money(customer.unappliedCredit)] as const]
    : []

  return letterWithTable({
    subject: subjectLine(`${text.subjects[tone]} ${text.from} ${letter.issuerName}`),
    before: [text.greeting(letter.customerName), text.intros[tone]!],
    columns: text.columns,
    rows: customer.items
      .filter((item) => item.leftOut === null)
      .map((item) => [
        item.number,
        day(item.dueDate),
        String(item.daysOverdue),
        money(item.openAmount),
      ]),
    totals: [[text.total, money(customer.amount)], ...credit],
    after: [text.note(day(today))],
  })
}
