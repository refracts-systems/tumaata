import type {
  DocumentData,
  DocumentField,
} from "../../../../framework/foundation/document-template/mod.ts"
import type { DocumentBillingAddress, DocumentPartyIdentity } from "./contract.ts"

/** How a party stands in the fields a document releases to its form templates (ADR-0235). */

type Address = typeof DocumentBillingAddress.Type

export const addressField = {
  name: "address",
  label: { id: "Alamat", en: "Address" },
  type: "group",
  optional: true,
  fields: [
    { name: "text", label: { id: "Alamat lengkap", en: "Full address" }, type: "text" },
    { name: "line1", label: { id: "Baris 1", en: "Line 1" }, type: "text" },
    { name: "line2", label: { id: "Baris 2", en: "Line 2" }, type: "text", optional: true },
    { name: "city", label: { id: "Kota", en: "City" }, type: "text" },
    { name: "region", label: { id: "Provinsi", en: "Region" }, type: "text", optional: true },
    {
      name: "postalCode",
      label: { id: "Kode pos", en: "Postal code" },
      type: "text",
      optional: true,
    },
    { name: "country", label: { id: "Kode negara", en: "Country code" }, type: "code" },
  ],
} as const satisfies DocumentField

export const identifiersField = {
  name: "identifiers",
  label: { id: "Nomor identitas", en: "Identifiers" },
  type: "list",
  fields: [
    { name: "scheme", label: { id: "Jenis", en: "Kind" }, type: "text" },
    { name: "value", label: { id: "Nomor", en: "Number" }, type: "text", exact: true },
  ],
} as const satisfies DocumentField

export const addressData = (address: Omit<Address, "id"> | null): DocumentData | null => {
  if (address === null) return null
  const { line1, line2, city, region, postalCode, countryCode } = address

  const place = [city, region, postalCode].filter((part) => part !== null).join(" ")

  return {
    text: [line1, line2, place].filter((part) => part !== null).join(", "),
    line1,
    line2,
    city,
    region,
    postalCode,
    country: countryCode,
  }
}

export const identifiersData = (identifiers: DocumentPartyIdentity["identifiers"]) =>
  identifiers.map(({ scheme, value }): DocumentData => ({ scheme, value }))
