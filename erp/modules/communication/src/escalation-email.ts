import type { SituationType } from "../../situations/mod.ts"
import type * as Schema from "effect/Schema"

type Facts = {
  readonly type: Schema.Schema.Type<typeof SituationType>
  readonly severity: "low" | "medium" | "high"
  readonly escalationLevel: number
}

const typeText = {
  receivable_overdue: "Piutang lewat jatuh tempo",
  bill_mismatch: "Tagihan tidak cocok dengan pesanan",
  approval_waiting: "Persetujuan menunggu terlalu lama",
} as const satisfies Record<Facts["type"], string>

const severityText = { low: "Rendah", medium: "Sedang", high: "Tinggi" } as const

/**
 * The e-mail of one escalation, in Indonesian, the default language of ADR-0144. It names the kind
 * of situation and nothing from the owning document, so every value is fixed text and needs no
 * escaping; the reader opens the rest under their own access.
 */
export const escalationEmail = (facts: Facts) => {
  const subject = `Situasi belum ditangani: ${typeText[facts.type]}`
  const role = facts.escalationLevel === 1 ? "pemilik alur" : "atasan"

  const lines = [
    `Belum ada yang mengambil situasi ini, jadi diteruskan kepada Anda sebagai ${role}.`,
    `Jenis: ${typeText[facts.type]}`,
    `Tingkat kepentingan: ${severityText[facts.severity]}`,
    "Buka tumaata untuk melihat dan mengambilnya.",
  ]

  return {
    subject,
    html: `<h1>${subject}</h1>${lines.map((line) => `<p>${line}</p>`).join("")}`,
    text: [subject, ...lines].join("\n\n"),
  }
}
