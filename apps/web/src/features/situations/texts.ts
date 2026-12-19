import type {
  NextStep,
  Severity,
  SituationType,
} from "../../shared/contracts/generated/situations.ts"

interface Texts {
  /** The link of each next step the server suggests (ADR-0178). */
  readonly steps: Readonly<Record<NextStep["messageCode"], string>>
  readonly types: Readonly<Record<SituationType, string>>
  readonly severities: Readonly<Record<Severity, string>>
  readonly basis: (type: string, severity: string, since: string) => string
}

/** A key missing in either language is a type error, and neither falls back to the other. */
export const texts: Readonly<Record<"id" | "en", Texts>> = {
  id: {
    steps: {
      "situations.next_step.open_overdue_invoice": "Buka faktur yang lewat jatuh tempo",
      "situations.next_step.open_bill_variance": "Buka tagihan dan periksa selisihnya",
      "situations.next_step.open_waiting_request":
        "Buka daftar permintaan yang menunggu persetujuan",
    },
    types: {
      receivable_overdue: "Faktur lewat jatuh tempo",
      bill_mismatch: "Tagihan pemasok berbeda dari penerimaan",
      approval_waiting: "Persetujuan terlalu lama menunggu",
    },
    severities: { low: "Rendah", medium: "Sedang", high: "Tinggi" },
    basis: (type, severity, since) =>
      `Aturan tetap untuk "${type}". Tingkat ${severity}, terdeteksi ${since}.`,
  },
  en: {
    steps: {
      "situations.next_step.open_overdue_invoice": "Open the overdue invoice",
      "situations.next_step.open_bill_variance": "Open the bill and check the difference",
      "situations.next_step.open_waiting_request": "Open the requests waiting for approval",
    },
    types: {
      receivable_overdue: "Invoice past its due date",
      bill_mismatch: "Supplier bill differs from the receipt",
      approval_waiting: "Approval waiting too long",
    },
    severities: { low: "Low", medium: "Medium", high: "High" },
    basis: (type, severity, since) =>
      `Fixed rule for "${type}". Severity ${severity}, detected ${since}.`,
  },
}
