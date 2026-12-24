import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { ApprovalService } from "../../../../framework/modules/approvals/mod.ts"
import { ExchangeRateService } from "../../accounting/mod.ts"
import { BillingService, BillVarianceSubject } from "../../billing/mod.ts"
import { PartyService } from "../../party/mod.ts"
import { PurchaseDocumentService } from "../../procurement/mod.ts"
import { SalesDocumentService } from "../../sales/mod.ts"
import { SettlementService } from "../../settlement/mod.ts"
import { billingState, paymentState } from "./chain.ts"
import {
  type CommonFailure,
  type DocumentNodeType,
  type DocumentReference,
  type ReferencedDocument,
  ReferencesInput,
} from "./contract.ts"

const ApprovalRequestType = "approvals.request"

/** The owner read that answers for each type; a billing document has one read for all its kinds. */
const readOf: ReadonlyMap<string, OwnerRead> = new Map([
  ["sales.quotation", "sales.quotation"],
  ["sales.order", "sales.order"],
  ["sales.delivery", "sales.delivery"],
  ["procurement.purchase_order", "procurement.purchase_order"],
  ["procurement.receipt", "procurement.receipt"],
  ["procurement.return", "procurement.return"],
  ["billing.document", "billing.document"],
  [BillVarianceSubject, "billing.document"],
  ["billing.customer_invoice", "billing.document"],
  ["billing.customer_credit_note", "billing.document"],
  ["billing.supplier_bill", "billing.document"],
  ["billing.supplier_credit_note", "billing.document"],
  ["settlement.payment", "settlement.payment"],
])

type OwnerRead =
  | "sales.quotation"
  | "sales.order"
  | "sales.delivery"
  | "procurement.purchase_order"
  | "procurement.receipt"
  | "procurement.return"
  | "billing.document"
  | "settlement.payment"

type Scope = {
  readonly principal: Schema.Schema.Type<typeof ReferencesInput>["principal"]
  readonly tenantId: string
}

type Target = { readonly type: string; readonly id: string }

/** What a reference stands for, or why the caller is not told. */
type Resolution = Target | "denied" | "missing"

/** A document before Party names its party and Accounting its currency. */
type Found = Omit<ReferencedDocument, "party"> & { readonly relationshipId: string | null }

/** The rows of an owner that allows the caller, or null from one that does not. */
const allowed = <A>(read: Effect.Effect<A, CommonFailure>) =>
  read.pipe(Effect.catchTag("AuthorizationDenied", () => Effect.succeed(null)))

const unique = (values: ReadonlyArray<string | null>): ReadonlyArray<string> => [
  ...new Set(values.filter((value) => value !== null)),
]

/** A reference names one kind of billing document, or any of them. */
const isOfType = (asked: string, found: DocumentNodeType): boolean =>
  asked === found ||
  asked === "billing.document" ||
  (asked === BillVarianceSubject && found === "billing.supplier_bill")

/** What Party knows about a document's party, or null when Party refuses the caller. */
type PartyBook = {
  readonly byId: ReadonlyMap<string, PartyEntry>
  readonly byRelationship: ReadonlyMap<string, PartyEntry>
} | null

type PartyEntry = {
  readonly partyId: string
  readonly name: string
  /** Known only through a relationship, which belongs to one legal entity. */
  readonly legalEntityId: string | null
}

const emptyBook: PartyBook = { byId: new Map(), byRelationship: new Map() }

const lookUp = <A>(book: ReadonlyMap<string, A>, key: string | null): A | null =>
  key === null ? null : (book.get(key) ?? null)

const partyOf = (document: Found, book: PartyBook): PartyEntry | null =>
  book === null
    ? null
    : (lookUp(book.byRelationship, document.relationshipId) ?? lookUp(book.byId, document.partyId))

/** Sales names its own customers; for the other owners the name comes from Party. */
const withParty = (document: Found, book: PartyBook): ReferencedDocument => {
  const { relationshipId: _, ...found } = document

  if (found.partyName !== null) return { ...found, party: "shown" }

  const entry = partyOf(document, book)

  if (entry === null) return { ...found, party: book === null ? "denied" : "unavailable" }

  return {
    ...found,
    // A purchase order confirmed before it recorded a legal entity shows the one its supplier belongs to.
    legalEntityId: found.legalEntityId ?? entry.legalEntityId,
    partyId: entry.partyId,
    partyName: entry.name,
    party: "shown",
  }
}

/** An amount without its own currency is in the base currency of its legal entity. */
const needsCurrency = (document: ReferencedDocument): boolean =>
  document.amount !== null && document.currency === null

const answerFor = (
  reference: Target,
  target: Resolution,
  documents: ReadonlyMap<OwnerRead, ReadonlyMap<string, ReferencedDocument> | null>,
): DocumentReference => {
  if (target === "denied" || target === "missing") {
    return { ...reference, access: target, document: null }
  }

  const read = readOf.get(target.type)

  if (read === undefined) return { ...reference, access: "unsupported", document: null }

  const rows = documents.get(read) ?? null

  if (rows === null) return { ...reference, access: "denied", document: null }

  const document = rows.get(target.id)

  return document === undefined || !isOfType(target.type, document.type)
    ? { ...reference, access: "missing", document: null }
    : { ...reference, access: "shown", document }
}

export const makeReferences = Effect.gen(function* () {
  const approvals = yield* ApprovalService
  const sales = yield* SalesDocumentService
  const purchasing = yield* PurchaseDocumentService
  const billing = yield* BillingService
  const settlement = yield* SettlementService
  const party = yield* PartyService
  const currencies = yield* ExchangeRateService

  /** The document each reference stands for: an approval request's subject, or itself. */
  const resolveTargets = Effect.fn("DocumentsService.references.targets")(function* (
    scope: Scope,
    references: ReadonlyArray<Target>,
  ) {
    const requestIds = references.flatMap((reference) =>
      reference.type === ApprovalRequestType ? [reference.id] : [],
    )

    if (requestIds.length === 0) return references

    const subjects = yield* allowed(
      approvals.findSubjects({ ...scope, requestIds: unique(requestIds) }),
    )

    const subjectOf = new Map(
      subjects?.map((subject): [string, Target] => [
        subject.requestId,
        { type: subject.subjectType, id: subject.subjectId },
      ]),
    )

    return references.map((reference): Resolution => {
      if (reference.type !== ApprovalRequestType) return reference

      return subjects === null ? "denied" : (subjectOf.get(reference.id) ?? "missing")
    })
  })

  const readOwner = Effect.fn("DocumentsService.references.owner")(function* (
    scope: Scope,
    read: OwnerRead,
    ids: ReadonlyArray<string>,
  ) {
    switch (read) {
      case "sales.quotation":
      case "sales.order":
      case "sales.delivery":
        return (yield* sales.findReferences({ ...scope, type: read, ids })).map((row): Found => ({
          ...row,
          type: read,
          relationshipId: null,
        }))
      case "procurement.purchase_order":
      case "procurement.receipt":
      case "procurement.return":
        return (yield* purchasing.findReferences({ ...scope, type: read, ids })).map(
          ({ supplierRelationshipId, ...row }): Found => ({
            ...row,
            type: read,
            partyId: null,
            partyName: null,
            relationshipId: supplierRelationshipId,
            currency: null,
          }),
        )
      case "billing.document":
        return (yield* billing.findReferences({ ...scope, ids })).map(
          ({ openAmount, total, ...row }): Found => ({
            ...row,
            state: billingState(row.type, openAmount),
            partyName: null,
            relationshipId: null,
            amount: total,
            currency: null,
          }),
        )
      case "settlement.payment":
        return (yield* settlement.findReferences({ ...scope, ids })).map(
          ({ unallocatedAmount, ...row }): Found => ({
            ...row,
            type: read,
            state: paymentState(unallocatedAmount),
            partyName: null,
            relationshipId: null,
            currency: null,
          }),
        )
    }
  })

  const readParties = Effect.fn("DocumentsService.references.parties")(function* (
    scope: Scope,
    documents: ReadonlyArray<Found>,
  ) {
    const unnamed = documents.filter((document) => document.partyName === null)

    if (unnamed.length === 0) return emptyBook

    const names = yield* allowed(
      party.findNames({
        ...scope,
        partyIds: unique(unnamed.map((document) => document.partyId)),
        relationshipIds: unique(unnamed.map((document) => document.relationshipId)),
      }),
    )

    if (names === null) return null

    return {
      byId: new Map(
        names.parties.map((entry) => [entry.partyId, { ...entry, legalEntityId: null }]),
      ),
      byRelationship: new Map(names.relationships.map((entry) => [entry.relationshipId, entry])),
    } satisfies PartyBook
  })

  const readCurrencies = Effect.fn("DocumentsService.references.currencies")(function* (
    scope: Scope,
    documents: ReadonlyArray<ReferencedDocument>,
  ) {
    const legalEntityIds = unique(
      documents.flatMap((document) => (needsCurrency(document) ? [document.legalEntityId] : [])),
    )

    if (legalEntityIds.length === 0) return new Map<string, string>()

    return (
      (yield* allowed(currencies.legalEntityCurrencies({ ...scope, legalEntityIds }))) ??
      new Map<string, string>()
    )
  })

  return Effect.fn("DocumentsService.references")(function* (
    input: Schema.Codec.Encoded<typeof ReferencesInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ReferencesInput)(input)
    const scope = { principal: decoded.principal, tenantId: decoded.tenantId }
    const targets = yield* resolveTargets(scope, decoded.references)
    const idsByRead = new Map<OwnerRead, Set<string>>()

    for (const target of targets) {
      if (target === "denied" || target === "missing") continue

      const read = readOf.get(target.type)

      if (read === undefined) continue

      idsByRead.set(read, (idsByRead.get(read) ?? new Set()).add(target.id))
    }

    const answers = yield* Effect.forEach(
      idsByRead,
      ([read, ids]) =>
        allowed(readOwner(scope, read, [...ids])).pipe(Effect.map((rows) => ({ read, rows }))),
      { concurrency: "unbounded" },
    )

    const book = yield* readParties(
      scope,
      answers.flatMap(({ rows }) => rows ?? []),
    )

    const named = answers.map(({ read, rows }) => ({
      read,
      rows: rows === null ? null : rows.map((row) => withParty(row, book)),
    }))

    const base = yield* readCurrencies(
      scope,
      named.flatMap(({ rows }) => rows ?? []),
    )

    const withCurrency = (document: ReferencedDocument): ReferencedDocument =>
      needsCurrency(document)
        ? { ...document, currency: lookUp(base, document.legalEntityId) }
        : document

    const documents = new Map(
      named.map(({ read, rows }) => [
        read,
        rows === null ? null : new Map(rows.map((row) => [row.id, withCurrency(row)])),
      ]),
    )

    return decoded.references.map((reference, index) =>
      answerFor(reference, targets[index]!, documents),
    )
  })
})
