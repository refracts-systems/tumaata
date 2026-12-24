import { escapeHtml } from "./html.ts"

/** Written from the decimal text, so no digit passes through a float. */
export const decimalText = (
  value: string,
  { group, decimal }: { readonly group: string; readonly decimal: string },
  digits: number,
) => {
  const [whole = "0", fraction = ""] = value.split(".")
  const kept = fraction.replace(/0+$/, "").padEnd(digits, "0")
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, group)

  return kept === "" ? grouped : `${grouped}${decimal}${kept}`
}

/** A header line cannot hold a control character, which a company name could contain. */
export const subjectLine = (value: string) => value.replace(/\p{Cc}+/gu, " ")

interface EmailBody {
  readonly subject: string
  readonly before: ReadonlyArray<string>
  readonly columns: ReadonlyArray<string>
  readonly rows: ReadonlyArray<ReadonlyArray<string>>
  readonly totals: ReadonlyArray<readonly [label: string, value: string]>
  readonly after: ReadonlyArray<string>
}

/** One letter with a table, as HTML and as plain text with the same words. */
export const letterWithTable = ({ subject, before, columns, rows, totals, after }: EmailBody) => {
  const cells = (tag: "th" | "td", values: ReadonlyArray<string>) =>
    `<tr>${values.map((value) => `<${tag}>${escapeHtml(value)}</${tag}>`).join("")}</tr>`

  const paragraphs = (lines: ReadonlyArray<string>) =>
    lines.map((line) => `<p>${escapeHtml(line)}</p>`)

  const totalLines = totals.map(([label, value]) => `${label}: ${value}`)

  return {
    subject,
    html: [
      `<h1>${escapeHtml(subject)}</h1>`,
      ...paragraphs(before),
      `<table><thead>${cells("th", columns)}</thead>`,
      `<tbody>${rows.map((row) => cells("td", row)).join("")}</tbody></table>`,
      ...paragraphs(totalLines),
      ...paragraphs(after),
    ].join(""),
    text: [
      subject,
      ...before,
      [columns, ...rows].map((row) => row.join(" | ")).join("\n"),
      totalLines.join("\n"),
      ...after,
    ].join("\n\n"),
  }
}
