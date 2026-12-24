import type * as Schema from "effect/Schema"

import { type SituationType, SituationTypeWords, SeverityWords } from "../../situations/mod.ts"

type Facts = {
  readonly type: Schema.Schema.Type<typeof SituationType>
  readonly severity: "low" | "medium" | "high"
  readonly escalationLevel: number
}

/**
 * The e-mail of one escalation, in Indonesian, the default language of ADR-0144. It names the kind
 * of situation and nothing from the owning document, so every value is fixed text and needs no
 * escaping; the reader opens the rest under their own access.
 */
export const escalationEmail = (facts: Facts) => {
  const type = SituationTypeWords[facts.type].id
  const subject = `Situasi belum ditangani: ${type}`
  const role = facts.escalationLevel === 1 ? "pemilik alur" : "atasan"

  const lines = [
    `Belum ada yang mengambil situasi ini, jadi diteruskan kepada Anda sebagai ${role}.`,
    `Jenis: ${type}`,
    `Tingkat kepentingan: ${SeverityWords[facts.severity].id}`,
    "Buka tumaata untuk melihat dan mengambilnya.",
  ]

  return {
    subject,
    html: `<h1>${subject}</h1>${lines.map((line) => `<p>${line}</p>`).join("")}`,
    text: [subject, ...lines].join("\n\n"),
  }
}
