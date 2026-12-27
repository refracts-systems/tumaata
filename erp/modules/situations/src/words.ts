import type { Severity, SituationType } from "./rules.ts"

type Language = "id" | "en"

/** A code's name in every interface language, and what it means here (ADR-0180). */
export type Word = Readonly<Record<Language, string>> & { readonly definition: string }

/** One name for each situation in every screen, e-mail, and report. */
export const SituationTypeWords = {
  receivable_overdue: {
    id: "Faktur lewat jatuh tempo",
    en: "Invoice past its due date",
    definition:
      "A customer invoice has an open balance after its due date. It names one invoice, not everything that the customer owes.",
  },
  bill_mismatch: {
    id: "Tagihan pemasok berbeda dari penerimaan",
    en: "Supplier bill differs from the receipt",
    definition:
      "A supplier bill asks for more than was received or agreed, and the difference waits for a decision.",
  },
  approval_waiting: {
    id: "Persetujuan terlalu lama menunggu",
    en: "Approval waiting too long",
    definition:
      "Nobody has decided a request within the working days it may wait. The request itself has no deadline.",
  },
  ticket_response_deadline: {
    id: "Batas jawaban tiket",
    en: "Ticket response deadline",
    definition:
      "Nobody has answered a ticket, and half or more of the promised time to the first answer is used.",
  },
  ticket_resolution_deadline: {
    id: "Batas penyelesaian tiket",
    en: "Ticket resolution deadline",
    definition:
      "A ticket is not solved, and half or more of the promised time to solve it is used. A pause while the requester is asked does not count.",
  },
  payee_account_unconfirmed: {
    id: "Rekening penerima belum dikonfirmasi",
    en: "Payee account not confirmed",
    definition:
      "Somebody paid a party whose bank account they had entered themselves, and no second person has compared the account with what the party sent.",
  },
  delivery_difference: {
    id: "Selisih pengiriman belum diputuskan",
    en: "Delivery difference not decided",
    definition:
      "A customer received less than was delivered, and nobody has decided to credit, replace, or refuse the missing units.",
  },
  return_waiting: {
    id: "Retur pelanggan terlalu lama menunggu",
    en: "Customer return waiting too long",
    definition:
      "A return that a customer asked for has no decision after two days, or its goods have not come back after two weeks.",
  },
  payment_promise_broken: {
    id: "Janji bayar tidak ditepati",
    en: "Promise to pay not kept",
    definition:
      "The day by which a customer said they would pay has passed, and the invoices of that promise are still open.",
  },
  delivery_late: {
    id: "Pengiriman lewat tanggal janji",
    en: "Delivery past its promised day",
    definition:
      "The day an order was promised for has passed, and part of it is not delivered. A new day with its reason, or the delivery, ends it.",
  },
  arrival_late: {
    id: "Barang dari pemasok terlambat",
    en: "Goods from a supplier are late",
    definition:
      "The day a supplier promised, or else the day we asked for, has passed, and part of the purchase order has not been received.",
  },
  lot_date_near: {
    id: "Stok mendekati tanggal batasnya",
    en: "Stock near its last day",
    definition:
      "A warehouse holds usable units of a lot that soon expires or has to be tested again, or whose day has passed. Selling, testing, blocking, or removing them ends it.",
  },
  allowance_used: {
    id: "Jatah jam kontrak hampir habis",
    en: "Included time nearly used",
    definition:
      "The time worked for a customer reached four fifths of what their service agreement includes, or passed it. The next month, a new agreement, or a correction of the time ends it.",
  },
  recall_quiet: {
    id: "Penarikan barang tidak bergerak",
    en: "Recall without news",
    definition:
      "Nobody recorded a contact with a customer about an open recall for a week. A recorded contact or closing the recall ends it.",
  },
  duty_exception_ending: {
    id: "Pengecualian tugas berakhir",
    en: "Duty exception ending",
    definition:
      "One person holds two duties that should be apart, and the exception that allowed it ends within a week or has ended.",
  },
  access_review_due: {
    id: "Tinjauan akses sudah waktunya",
    en: "Access review due",
    definition:
      "The time between two access reviews has passed and nobody has opened the next one.",
  },
  access_review_unanswered: {
    id: "Tinjauan akses belum dijawab",
    en: "Access review unanswered",
    definition:
      "An open access review has items without an answer close to its last day or after it.",
  },
  access_request_waiting: {
    id: "Permintaan akses menunggu jawaban",
    en: "Access request waiting",
    definition: "Somebody asked for a role, and nobody has granted or declined it yet.",
  },
  emergency_access_asked: {
    id: "Akses darurat diminta",
    en: "Emergency access asked for",
    definition: "Somebody asked for emergency access, and nobody has given or declined it yet.",
  },
  emergency_access_ended: {
    id: "Akses darurat perlu ditinjau",
    en: "Emergency access to look back at",
    definition: "Emergency access ended, and nobody else has looked back at it yet.",
  },
  emergency_sign_in: {
    id: "Login darurat dipakai",
    en: "Emergency sign-in used",
    definition:
      "Somebody signed in through the emergency issuer, and nobody else has looked back at it yet.",
  },
  sign_in_failures: {
    id: "Lonjakan gagal masuk",
    en: "Many failed sign-ins",
    definition:
      "Within ten minutes of the last day, twenty sign-ins of members failed. It ends by itself a day later.",
  },
  upkeep_due: {
    id: "Sistem login atau secret perlu diurus",
    en: "Sign-in system or secret needs care",
    definition:
      "The version of the sign-in system has a known flaw, a secret is close to a year old, or the daily check of both stopped.",
  },
} as const satisfies Readonly<Record<SituationType, Word>>

/** How soon a situation needs somebody. A ticket has a priority, which is another scale. */
export const SeverityWords = {
  low: { id: "Rendah", en: "Low", definition: "Can wait for the next look at the list." },
  medium: { id: "Sedang", en: "Medium", definition: "Needs somebody within its normal time." },
  high: { id: "Tinggi", en: "High", definition: "Comes first in every list." },
} as const satisfies Readonly<Record<Severity, Word>>
