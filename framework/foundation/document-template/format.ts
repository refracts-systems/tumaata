import type { FieldFormat } from "./template.ts"
import type { ScalarType } from "./data-contract.ts"

export type DocumentLanguage = "id" | "en"

/** Digits as a sign, a whole part, and a fraction. No amount passes through a floating number. */
const decimalPattern = /^(-?)(\d+)(?:\.(\d+))?$/

const separators = { id: { group: ".", decimal: "," }, en: { group: ",", decimal: "." } } as const

const symbols = new Map([
  ["IDR", "Rp"],
  ["USD", "US$"],
  ["EUR", "€"],
  ["GBP", "£"],
  ["SGD", "S$"],
  ["JPY", "¥"],
])

const grouped = (digits: string, separator: string) => digits.replace(/\B(?=(\d{3})+$)/g, separator)

export const currencyPrefix = (
  currency: string,
  shown: Extract<FieldFormat, { readonly kind: "money" }>["currency"],
) => {
  if (shown === "none" || currency === "") return ""

  return `${shown === "symbol" ? (symbols.get(currency) ?? currency) : currency} `
}

const formatNumber = (value: string, language: DocumentLanguage, decimals?: number) => {
  const match = decimalPattern.exec(value)

  if (match === null) return value
  const [, sign, whole = "", fraction = ""] = match
  const { group, decimal } = separators[language]
  // Trailing zeros go, but no digit that says something.
  const kept = fraction.replace(/0+$/, "")

  // An amount shows both digits of its cents as soon as it has any.
  const shown = kept.padEnd(decimals === 0 && kept.length > 0 ? 2 : (decimals ?? 0), "0")

  return `${sign}${grouped(whole, group)}${shown === "" ? "" : decimal + shown}`
}

const months = {
  id: [
    "Januari",
    "Februari",
    "Maret",
    "April",
    "Mei",
    "Juni",
    "Juli",
    "Agustus",
    "September",
    "Oktober",
    "November",
    "Desember",
  ],
  en: [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ],
} as const

const formatDate = (
  value: string,
  style: "short" | "medium" | "long",
  language: DocumentLanguage,
) => {
  const match = /^(\d{4})-(\d\d)-(\d\d)/.exec(value)

  if (match === null) return value
  const [, year, month, day] = match

  if (style === "short") return `${day}/${month}/${year}`
  const name = months[language][Number(month) - 1] ?? month!

  return `${Number(day)} ${style === "long" ? name : name.slice(0, 3)} ${year}`
}

const digitsId = [
  "",
  "satu",
  "dua",
  "tiga",
  "empat",
  "lima",
  "enam",
  "tujuh",
  "delapan",
  "sembilan",
  "sepuluh",
  "sebelas",
]

const belowThousandId = (value: number): string => {
  if (value < 12) return digitsId[value]!

  if (value < 20) return `${digitsId[value - 10]} belas`

  if (value < 100) return `${digitsId[Math.floor(value / 10)]} puluh ${belowThousandId(value % 10)}`

  return `${value < 200 ? "seratus" : `${digitsId[Math.floor(value / 100)]} ratus`} ${belowThousandId(value % 100)}`
}

const digitsEn = [
  "",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
]

const tensEn = [
  "",
  "",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
]

const belowThousandEn = (value: number): string => {
  if (value < 20) return digitsEn[value]!

  if (value < 100) {
    const unit = digitsEn[value % 10]!

    return tensEn[Math.floor(value / 10)]! + (unit === "" ? "" : `-${unit}`)
  }

  return `${digitsEn[Math.floor(value / 100)]} hundred ${belowThousandEn(value % 100)}`
}

const scales = {
  id: ["", "ribu", "juta", "miliar", "triliun", "kuadriliun"],
  en: ["", "thousand", "million", "billion", "trillion", "quadrillion"],
} as const

const wholeInWords = (value: bigint, language: DocumentLanguage) => {
  if (value === 0n) return language === "id" ? "nol" : "zero"
  const parts: string[] = []

  for (let rest = value, scale = 0; rest > 0n; rest /= 1000n, scale++) {
    const part = Number(rest % 1000n)

    if (part === 0) continue

    // "Seribu" is one word; every other scale counts its one.
    if (language === "id" && scale === 1 && part === 1) parts.unshift("seribu")
    else {
      const words = language === "id" ? belowThousandId(part) : belowThousandEn(part)
      parts.unshift(`${words} ${scales[language][scale]}`)
    }
  }

  return parts.join(" ").replace(/\s+/g, " ").trim()
}

type UnitNames = Record<DocumentLanguage, readonly [unit: string, cent: string]>

const units = new Map<string, UnitNames>([
  ["IDR", { id: ["rupiah", "sen"], en: ["rupiah", "sen"] }],
  ["USD", { id: ["dolar Amerika Serikat", "sen"], en: ["US dollars", "cents"] }],
  ["EUR", { id: ["euro", "sen"], en: ["euros", "cents"] }],
  ["SGD", { id: ["dolar Singapura", "sen"], en: ["Singapore dollars", "cents"] }],
])

/** The largest whole part that has a name here; a longer one prints as digits. */
const longestInWords = 18

export const amountInWords = (value: string, currency: string, language: DocumentLanguage) => {
  const match = decimalPattern.exec(value)

  if (match === null || match[2]!.replace(/^0+/, "").length > longestInWords) return value
  const [, sign, whole = "0", fraction = ""] = match

  const [unit, cent] = units.get(currency)?.[language] ?? [
    currency,
    language === "id" ? "sen" : "cents",
  ]

  const cents = Number(fraction.padEnd(2, "0").slice(0, 2))

  const words =
    `${sign === "-" ? "minus " : ""}${wholeInWords(BigInt(whole), language)} ${unit}` +
    (cents === 0
      ? ""
      : `${language === "id" ? " " : " and "}${wholeInWords(BigInt(cents), language)} ${cent}`)

  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The format a field prints in when the template names none. */
export const defaultFormat = (type: ScalarType): FieldFormat => {
  if (type === "money") return { kind: "money", currency: "none", decimals: 2 }

  if (type === "number") return { kind: "number" }

  return type === "date" ? { kind: "date", style: "long" } : { kind: "text" }
}

const formats: Record<ScalarType, ReadonlyArray<FieldFormat["kind"]>> = {
  text: ["text"],
  code: ["text"],
  number: ["number", "text"],
  money: ["money", "words", "number"],
  date: ["date", "text"],
}

/** Whether a field of this type can print in this format. */
export const canFormat = (type: ScalarType, format: FieldFormat) =>
  formats[type].includes(format.kind)

export const formatValue = (
  value: string,
  format: FieldFormat,
  context: { readonly language: DocumentLanguage; readonly currency: string },
) => {
  if (format.kind === "text") return format.upper === true ? value.toUpperCase() : value

  if (format.kind === "number") return formatNumber(value, context.language)

  if (format.kind === "date") return formatDate(value, format.style, context.language)

  if (format.kind === "words") return amountInWords(value, context.currency, context.language)

  return (
    currencyPrefix(context.currency, format.currency) +
    formatNumber(value, context.language, format.decimals)
  )
}

/** Compares two exact decimals; undefined when one is not a number. */
export const compareDecimals = (left: string, right: string) => {
  const [a, b] = [decimalPattern.exec(left), decimalPattern.exec(right)]

  if (a === null || b === null) return undefined
  const scale = Math.max(a[3]?.length ?? 0, b[3]?.length ?? 0)
  const difference = scaled(a, scale) - scaled(b, scale)

  if (difference === 0n) return 0

  return difference > 0n ? 1 : -1
}

const scaled = ([, sign, whole, fraction = ""]: RegExpExecArray, scale: number) =>
  BigInt(`${sign}${whole}${fraction.padEnd(scale, "0")}`)

/** The exact sum of decimals, with as many decimals as the longest of them. */
export const sumDecimals = (values: ReadonlyArray<string>) => {
  const matches = values.flatMap((value) => {
    const match = decimalPattern.exec(value)

    return match === null ? [] : [match]
  })

  const scale = matches.reduce((longest, match) => Math.max(longest, match[3]?.length ?? 0), 0)

  if (matches.length === 0) return "0"
  const total = matches.reduce((sum, match) => sum + scaled(match, scale), 0n)
  const digits = (total < 0n ? -total : total).toString().padStart(scale + 1, "0")
  const sign = total < 0n ? "-" : ""

  return scale === 0
    ? `${sign}${digits}`
    : `${sign}${digits.slice(0, -scale)}.${digits.slice(-scale)}`
}
