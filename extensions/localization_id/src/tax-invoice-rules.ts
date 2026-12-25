import { formatSignedMinor, requireExactMajorToMinor } from "../../../framework/foundation/mod.ts"
import type { CoretaxInvoice, CoretaxLine } from "./coretax-xml.ts"
import { npwpOf } from "./identifiers.ts"
import type { TaxInvoiceProblem, TransactionCode } from "./tax-invoice-contract.ts"

/** What other modules know about one customer invoice, read before any rule is asked. */
export interface TaxInvoiceFacts {
  readonly number: string
  readonly date: string
  readonly fromPreviousSystem: boolean
  /** Money came in for one of its orders before the invoice. */
  readonly advanceReceived: boolean
  readonly credited: boolean
  /** The days of the deliveries that a joined invoice names; empty for an invoice of one order. */
  readonly deliveredOn: ReadonlyArray<string>
  readonly lines: ReadonlyArray<{
    readonly name: string
    readonly quantity: string
    readonly unitPrice: string
    readonly netAmount: string
    readonly tax: string
    /** The rate in force on the invoice date, with four decimals; null without a tax code. */
    readonly rate: string | null
    /** Null when the line names no product. */
    readonly product: { readonly service: boolean; readonly unitCode: string | null } | null
  }>
  readonly buyer: {
    readonly name: string
    readonly person: boolean
    readonly address: string
    readonly identifiers: ReadonlyArray<{ readonly scheme: string; readonly value: string }>
    /** The numbers of the places that are valid on the invoice date. */
    readonly places: ReadonlyArray<string>
  }
  /** Null when our place is not valid on the invoice date. */
  readonly sellerPlace: string | null
}

export interface TaxInvoiceAssessment {
  readonly transactionCode: TransactionCode | null
  readonly problems: ReadonlyArray<TaxInvoiceProblem>
  /** Present only without problems. */
  readonly invoice: CoretaxInvoice | null
}

const minor = (value: string) => requireExactMajorToMinor(value, 2)

const major = (value: bigint) => formatSignedMinor(value, 2)

const rounded = (value: bigint, divisor: bigint) => (value + divisor / 2n) / divisor

/**
 * The tax base and the transaction code by the rate a line was charged. The statutory rate is 12
 * percent. Most supplies have a base of 11/12 of the price (code 04), which is 11 percent of the
 * price; a luxury good has the whole price (code 01).
 */
const bases = {
  "11.0000": { code: "04", baseOf: (net: bigint) => rounded(net * 11n, 12n) },
  "12.0000": { code: "01", baseOf: (net: bigint) => net },
} as const satisfies Record<
  string,
  { readonly code: TransactionCode; readonly baseOf: (net: bigint) => bigint }
>

const basisOf = (rate: string | null) =>
  rate === "11.0000" || rate === "12.0000" ? bases[rate] : undefined

type Line = TaxInvoiceFacts["lines"][number]

/** Coretax takes a tax that differs less than one rupiah from its own calculation. */
const taxDiffers = (line: Line, base: bigint) => {
  const difference = minor(line.tax) - rounded(base * 12n, 100n)

  return difference >= 100n || difference <= -100n
}

const taxProblem = (line: Line): TaxInvoiceProblem | undefined => {
  if (line.rate === null || line.rate === "0.0000") return "untaxed-line"

  const basis = basisOf(line.rate)

  if (basis === undefined) return "rate-not-supported"

  return taxDiffers(line, basis.baseOf(minor(line.netAmount))) ? "tax-differs" : undefined
}

const productProblem = ({ product }: Line): TaxInvoiceProblem | undefined => {
  if (product === null) return "line-without-product"

  return product.unitCode === null ? "unit-without-code" : undefined
}

const toLine = (line: Line): CoretaxLine => ({
  kind: line.product?.service === true ? "B" : "A",
  name: line.name,
  unit: line.product?.unitCode ?? "",
  price: line.unitPrice,
  quantity: line.quantity,
  taxBase: line.netAmount,
  otherTaxBase: major(basisOf(line.rate)?.baseOf(minor(line.netAmount)) ?? 0n),
  rate: "12",
  tax: line.tax,
})

type Identified =
  | { readonly buyer: CoretaxInvoice["buyer"]; readonly problem: null }
  | { readonly buyer: null; readonly problem: TaxInvoiceProblem }

const identified = (buyer: CoretaxInvoice["buyer"]): Identified => ({ buyer, problem: null })

const unidentified = (problem: TaxInvoiceProblem): Identified => ({ buyer: null, problem })

/** A taxpayer is named by its number and place, any other person by the NIK and an address. */
const identifyBuyer = ({
  name,
  person,
  address,
  identifiers,
  places,
}: TaxInvoiceFacts["buyer"]): Identified => {
  const taxNumber = npwpOf(identifiers)

  if (taxNumber !== undefined) {
    const [place, another] = places

    if (place === undefined) return unidentified("buyer-place-missing")

    if (another !== undefined) return unidentified("buyer-place-unclear")

    return identified({
      taxNumber: place.slice(0, 16),
      document: "TIN",
      documentNumber: "",
      name,
      address,
      place,
    })
  }

  const nationalId = person ? identifiers.find(({ scheme }) => scheme === "NIK") : undefined

  if (nationalId === undefined) return unidentified("buyer-without-tax-number")

  if (address === "") return unidentified("buyer-address-missing")

  return identified({
    taxNumber: "0".repeat(16),
    document: "National ID",
    documentNumber: nationalId.value.replace(/\D/g, ""),
    name,
    address,
    place: "000000",
  })
}

const monthOf = (day: string) => day.slice(0, 7)

/** A joined tax invoice covers one calendar month and is made within it (PER-11/PJ/2025, article 32). */
const isWithinMonth = ({ date, deliveredOn }: TaxInvoiceFacts) =>
  deliveredOn.every((day) => monthOf(day) === monthOf(date))

/** What keeps the document out of a file whatever is recorded about its buyer. */
const documentProblems = (facts: TaxInvoiceFacts): ReadonlyArray<TaxInvoiceProblem> => [
  ...(facts.fromPreviousSystem ? ["from-previous-system" as const] : []),
  ...(facts.advanceReceived ? ["advance-received" as const] : []),
  ...(facts.credited ? ["credited" as const] : []),
  ...(isWithinMonth(facts) ? [] : ["delivered-in-another-month" as const]),
  ...(facts.sellerPlace === null ? ["seller-place-not-valid" as const] : []),
]

/** Decides whether an invoice can go to Coretax, and what the file says about it. */
export const assessTaxInvoice = (facts: TaxInvoiceFacts): TaxInvoiceAssessment => {
  const codes = new Set(facts.lines.map(({ rate }) => basisOf(rate)?.code))
  const [code] = codes
  const { buyer, problem } = identifyBuyer(facts.buyer)

  const problems = [
    ...new Set<TaxInvoiceProblem>([
      ...documentProblems(facts),
      ...facts.lines.flatMap((line) =>
        [taxProblem(line), productProblem(line)].filter((problem) => problem !== undefined),
      ),
      ...(codes.size > 1 && !codes.has(undefined) ? ["mixed-rates" as const] : []),
      ...(problem === null ? [] : [problem]),
    ]),
  ]

  const transactionCode = codes.size === 1 && code !== undefined ? code : null

  if (
    problems.length > 0 ||
    transactionCode === null ||
    buyer === null ||
    facts.sellerPlace === null
  )
    return { transactionCode, problems, invoice: null }

  return {
    transactionCode,
    problems,
    invoice: {
      date: facts.date,
      transactionCode,
      reference: facts.number,
      sellerPlace: facts.sellerPlace,
      buyer,
      lines: facts.lines.map(toLine),
    },
  }
}
