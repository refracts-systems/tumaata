import {
  type NextStep,
  type Severity,
  SeverityWords,
  type SituationType,
  SituationTypeWords,
} from "../../shared/contracts/generated/situations.ts"

interface Texts {
  /** The link of each next step the server suggests (ADR-0178). */
  readonly steps: Readonly<Record<NextStep["messageCode"], string>>
  readonly types: Readonly<Record<SituationType, string>>
  readonly severities: Readonly<Record<Severity, string>>
  readonly basis: (type: string, severity: string, since: string) => string
}

/** The names that the situations module gives its codes, in one language (ADR-0180). */
const names = <Code extends string>(
  words: Readonly<Record<Code, Readonly<Record<"id" | "en", string>>>>,
  language: "id" | "en",
) =>
  // SAFETY: the entries are built from the codes of words.
  Object.fromEntries(
    Object.entries<Readonly<Record<"id" | "en", string>>>(words).map(([code, word]) => [
      code,
      word[language],
    ]),
  ) as Readonly<Record<Code, string>>

/** A key missing in either language is a type error, and neither falls back to the other. */
export const texts: Readonly<Record<"id" | "en", Texts>> = {
  id: {
    steps: {
      "situations.next_step.open_overdue_invoice": "Buka faktur yang lewat jatuh tempo",
      "situations.next_step.open_bill_variance": "Buka tagihan dan periksa selisihnya",
      "situations.next_step.open_waiting_request":
        "Buka daftar permintaan yang menunggu persetujuan",
      "situations.next_step.open_ticket": "Buka tiketnya",
      "situations.next_step.open_duty_conflicts": "Buka daftar tugas yang bentrok",
      "situations.next_step.open_access_reviews": "Buka tinjauan akses",
      "situations.next_step.open_access_requests": "Jawab permintaan akses",
      "situations.next_step.open_payee_accounts": "Buka rekening penerima",
      "situations.next_step.open_delivery_difference": "Buka pengiriman dan putuskan selisihnya",
      "situations.next_step.open_customer_return": "Buka retur pelanggan",
      "situations.next_step.open_broken_promise": "Buka janji bayar pelanggan",
      "situations.next_step.open_late_order": "Buka pesanan, kirim, atau beri tanggal baru",
      "situations.next_step.open_late_purchase": "Buka pesanan pembelian dan tanyakan pemasoknya",
      "situations.next_step.open_lots_near_date": "Buka daftar lot yang mendekati tanggalnya",
      "situations.next_step.open_agreement_use": "Lihat tiket yang memakai jatah kontrak",
      "situations.next_step.open_recall": "Buka penarikan dan hubungi pelanggannya",
    },
    types: names(SituationTypeWords, "id"),
    severities: names(SeverityWords, "id"),
    basis: (type, severity, since) =>
      `Aturan tetap untuk "${type}". Tingkat ${severity}, terdeteksi ${since}.`,
  },
  en: {
    steps: {
      "situations.next_step.open_overdue_invoice": "Open the overdue invoice",
      "situations.next_step.open_bill_variance": "Open the bill and check the difference",
      "situations.next_step.open_waiting_request": "Open the requests waiting for approval",
      "situations.next_step.open_ticket": "Open the ticket",
      "situations.next_step.open_duty_conflicts": "Open the conflicting duties",
      "situations.next_step.open_access_reviews": "Open the access reviews",
      "situations.next_step.open_access_requests": "Answer the access request",
      "situations.next_step.open_payee_accounts": "Open the payee's accounts",
      "situations.next_step.open_delivery_difference":
        "Open the delivery and decide the difference",
      "situations.next_step.open_customer_return": "Open the customer return",
      "situations.next_step.open_broken_promise": "Open the customer's promise to pay",
      "situations.next_step.open_late_order": "Open the order, deliver it, or give a new day",
      "situations.next_step.open_late_purchase": "Open the purchase order and ask its supplier",
      "situations.next_step.open_lots_near_date": "Open the lots that are near their date",
      "situations.next_step.open_agreement_use": "See the tickets that used the included time",
      "situations.next_step.open_recall": "Open the recall and contact its customers",
    },
    types: names(SituationTypeWords, "en"),
    severities: names(SeverityWords, "en"),
    basis: (type, severity, since) =>
      `Fixed rule for "${type}". Severity ${severity}, detected ${since}.`,
  },
}
