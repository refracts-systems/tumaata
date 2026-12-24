/** Taxpayer identifiers as the Indonesian tax authority and population registry issue them. */

/** Dots and dashes are how an NPWP is usually written; they carry no information. */
const digitsOf = (value: string) => value.replace(/[.\-\s]/g, "")

/** An NPWP is 15 digits (the format until 2023) or 16 digits (a NIK or the new 16-digit NPWP). */
export const npwpRejection = (value: string): string | undefined =>
  /^\d{15,16}$/.test(digitsOf(value))
    ? undefined
    : "An NPWP has 15 or 16 digits; dots and dashes are allowed"

/**
 * A NIK has 16 digits: a six-digit area code, the birth date as day, month and two-digit year
 * (women have 40 added to the day), and a four-digit sequence.
 */
export const nikRejection = (value: string): string | undefined => {
  const digits = digitsOf(value)

  if (!/^\d{16}$/.test(digits)) return "A NIK has 16 digits"

  const day = Number(digits.slice(6, 8))
  const month = Number(digits.slice(8, 10))

  const dayValid = (day >= 1 && day <= 31) || (day >= 41 && day <= 71)

  return dayValid && month >= 1 && month <= 12
    ? undefined
    : "The birth date inside a NIK is not a real date"
}

/** The 16-digit form: since 2024 a 15-digit NPWP is written with a zero in front. */
const sixteenDigits = (value: string) => digitsOf(value).padStart(16, "0")

type Identifiers = ReadonlyArray<{ readonly scheme: string; readonly value: string }>

const npwpsOf = (identifiers: Identifiers) =>
  identifiers.flatMap(({ scheme, value }) => (scheme === "NPWP" ? [sixteenDigits(value)] : []))

/** The 16-digit NPWP of a party, or undefined when none is recorded. */
export const npwpOf = (identifiers: Identifiers) => npwpsOf(identifiers)[0]

/**
 * A NITKU is the 16-digit NPWP of the taxpayer and six digits that Coretax gives the place. It is only
 * ever copied from Coretax, never made here.
 */
export const nitkuRejection = (
  value: string,
  ownerIdentifiers: Identifiers,
): string | undefined => {
  if (!/^\d{22}$/.test(value)) return "A NITKU has 22 digits, without dots or dashes"

  const taxpayers = npwpsOf(ownerIdentifiers)

  if (taxpayers.length === 0) return "Record the NPWP of the party first"

  return taxpayers.includes(value.slice(0, 16))
    ? undefined
    : "The first 16 digits of a NITKU are the NPWP of its party"
}

const rules = new Map([
  ["NPWP", npwpRejection],
  ["NIK", nikRejection],
])

/** The rejection reason for a value of a scheme this localization knows; undefined otherwise. */
export const identifierRejection = (input: {
  readonly scheme: string
  readonly value: string
}): string | undefined => rules.get(input.scheme)?.(input.value)

/** The same for the number of a place; NITKU is the only one that Indonesia has. */
export const placeRejection = (input: {
  readonly scheme: string
  readonly value: string
  readonly ownerIdentifiers: Identifiers
}): string | undefined =>
  input.scheme === "NITKU" ? nitkuRejection(input.value, input.ownerIdentifiers) : undefined
