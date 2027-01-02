import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Struct from "effect/Struct"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  type ReplicaConsistencyFailure,
  TrimmedText,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { EventIdempotencyConflict } from "../../../../framework/modules/messaging/mod.ts"
import { OpenItem } from "../../billing/mod.ts"
import { FoundPartyContacts } from "../../party/mod.ts"
import {
  type CustomerNotFound,
  CustomerObligations,
  FoundCustomer,
  LineObligation,
} from "../../sales/mod.ts"
import { PaymentPurpose } from "../../settlement/mod.ts"
import type { DocumentNotFound } from "./errors.ts"

/** The documents a chain can start from. */
export const FlowEntryType = Schema.Literals([
  "sales.quotation",
  "sales.order",
  "billing.customer_invoice",
  "billing.customer_credit_note",
  "billing.supplier_bill",
  "billing.supplier_credit_note",
  "procurement.purchase_order",
])

export type FlowEntryType = Schema.Schema.Type<typeof FlowEntryType>

export const DocumentNodeType = Schema.Literals([
  "sales.quotation",
  "sales.order",
  "sales.delivery",
  "billing.customer_invoice",
  "billing.customer_credit_note",
  "settlement.payment",
  "procurement.purchase_order",
  "procurement.receipt",
  "procurement.return",
  "billing.supplier_bill",
  "billing.supplier_credit_note",
])

export type DocumentNodeType = Schema.Schema.Type<typeof DocumentNodeType>

export const ChainInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  documentType: FlowEntryType,
  documentId: Uuid,
})

/** One document in a chain; `current` marks the document the chain was requested for. */
export const DocumentNode = Schema.Struct({
  type: DocumentNodeType,
  id: Uuid,
  number: Schema.NullOr(Schema.String),
  state: Schema.String,
  amount: Schema.NullOr(Schema.String),
  date: Schema.NullOr(Schema.String),
  current: Schema.Boolean,
})

export type DocumentNode = Schema.Schema.Type<typeof DocumentNode>

/** The outside application that keeps a thing of which tumaata shows only a summary (ADR-0315). */
export const ObjectOrigin = Schema.Struct({
  /** What the application calls itself. */
  application: Schema.String,
  /** What it calls this kind of thing. */
  kind: Schema.Struct({ id: Schema.String, en: Schema.String }),
  /** Where it opens there, on the server that an administrator approved. */
  link: Schema.NullOr(Schema.String),
  /** The application was removed, so this says how it was then. */
  removed: Schema.Boolean,
})

export type ObjectOrigin = Schema.Schema.Type<typeof ObjectOrigin>

/** A thing of another module that points at a document of a chain, such as a ticket about an order. */
export const RelatedObject = Schema.Struct({
  /** The id of the document in the chain. */
  about: Uuid,
  type: Schema.String,
  id: Uuid,
  number: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  state: Schema.String,
  date: Schema.NullOr(CalendarDate),
  /** Null for a thing of tumaata itself. */
  origin: Schema.NullOr(ObjectOrigin),
})

export type RelatedObject = Schema.Schema.Type<typeof RelatedObject>

/** Upstream and downstream documents in document order: earlier stages first, then by date. */
export const DocumentChain = Schema.Struct({
  /** The legal entity the billing documents of this chain belong to, when it has one. */
  legalEntityId: Schema.NullOr(Uuid),
  nodes: Schema.Array(DocumentNode),
  /** What other modules hold about these documents and the caller may see, by kind, the newest first. */
  related: Schema.Array(RelatedObject),
  /** A kind has more than these. */
  moreRelated: Schema.Boolean,
})

export type DocumentChain = Schema.Schema.Type<typeof DocumentChain>

export const SerialLookupInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  serial: Schema.String.check(
    Schema.makeFilter(
      (value) => value === value.trim() && value.length >= 1 && value.length <= 64,
      {
        expected: "a trimmed serial of 1 to 64 characters",
      },
    ),
  ),
})

export const LotTraceInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  itemId: Uuid,
  code: SerialLookupInput.fields.serial,
})

/** A document that moved the lot, as its owner names it. */
export const LotTraceMove = Schema.Struct({
  source: Schema.NullOr(Schema.Struct({ type: Schema.String, id: Uuid })),
  /** Why somebody corrected the stock, when no document stands behind it. */
  reason: Schema.NullOr(Schema.String),
  warehouseName: Schema.String,
  /** Positive when it came in. */
  quantity: Schema.String,
  movedAt: Schema.String,
  /** "denied" when the owner of the document refuses the caller; "none" for work inside the warehouse. */
  document: Schema.Literals(["shown", "denied", "none"]),
  number: Schema.NullOr(Schema.String),
  date: Schema.NullOr(CalendarDate),
  partyId: Schema.NullOr(Uuid),
  partyName: Schema.NullOr(Schema.String),
})

const LotParty = Schema.Struct({
  partyId: Schema.NullOr(Uuid),
  partyName: Schema.String,
  /** What it delivered or received, less what went back. */
  quantity: Schema.String,
})

/** One lot from its suppliers to its customers: what to block, and whom to call (ADR-0210). */
export const LotTrace = Schema.Struct({
  lotId: Uuid,
  code: Schema.String,
  itemId: Uuid,
  sku: Schema.String,
  itemName: Schema.String,
  unitOfMeasure: Schema.String,
  expiryDate: Schema.NullOr(CalendarDate),
  producedOn: Schema.NullOr(CalendarDate),
  /** The last day it may leave without being tested again. */
  retestOn: Schema.NullOr(CalendarDate),
  /** What the supplier calls the lot, when the code is not theirs. */
  supplierLot: Schema.NullOr(Schema.String),
  /** What the lot was recorded with before each correction, the oldest first. */
  corrections: Schema.Array(
    Schema.Struct({
      before: Schema.Struct({
        expiryDate: Schema.NullOr(CalendarDate),
        producedOn: Schema.NullOr(CalendarDate),
        retestOn: Schema.NullOr(CalendarDate),
        supplierLot: Schema.NullOr(Schema.String),
      }),
      reason: Schema.String,
      /** The document that tested the lot, or null when a person wrote the change. */
      source: Schema.NullOr(Schema.Struct({ type: Schema.String, id: Uuid })),
      correctedBy: Schema.String,
      correctedAt: Schema.String,
    }),
  ),
  heldIn: Schema.NullOr(Schema.Literals(["inspection", "blocked"])),
  stock: Schema.Array(
    Schema.Struct({
      warehouseId: Uuid,
      warehouseName: Schema.String,
      onHand: Schema.String,
      reserved: Schema.String,
      inspection: Schema.String,
      blocked: Schema.String,
    }),
  ),
  suppliers: Schema.Array(LotParty),
  /** The ones who still have some of it, the largest quantity first. */
  customers: Schema.Array(LotParty),
  /** Units that left or came by a document without a party the caller can see. */
  unknownParties: Schema.Boolean,
  moves: Schema.Array(LotTraceMove),
  namedOnHand: Schema.NullOr(Schema.String),
  everywhere: Schema.Boolean,
  more: Schema.Boolean,
})

export type LotTrace = Schema.Schema.Type<typeof LotTrace>

/**
 * A document that work points at, as its owner names it: a document type, any billing document, the
 * variance of a supplier bill, or an approval request, which stands for the document it is about.
 * An installed extension answers for its own kinds (ADR-0314). Any other type is "unsupported",
 * because a ticket may name anything.
 */
export const ReferencesInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  references: Schema.Array(Schema.Struct({ type: Schema.String, id: Uuid })).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(100),
  ),
})

/** What a list shows of a document. Null fields are unknown here, never zero. */
export const ReferencedDocument = Schema.Struct({
  type: Schema.String,
  id: Uuid,
  /** Null while the document is a draft. */
  number: Schema.NullOr(Schema.String),
  /** The title of a thing that has one, such as a ticket; null for a document. */
  name: Schema.NullOr(Schema.String),
  state: Schema.String,
  legalEntityId: Schema.NullOr(Uuid),
  partyId: Schema.NullOr(Uuid),
  partyName: Schema.NullOr(Schema.String),
  /** "denied" when the caller may read the document but not Party, which holds the name. */
  party: Schema.Literals(["shown", "denied", "unavailable"]),
  /** The document's total. What an approval is asked for is on the request and may be less. */
  amount: Schema.NullOr(Schema.String),
  /** The document's own currency, else its legal entity's; null when neither is known or readable. */
  currency: Schema.NullOr(Schema.String),
  date: Schema.NullOr(CalendarDate),
  /** Null for a thing of tumaata itself. */
  origin: Schema.NullOr(ObjectOrigin),
})

export type ReferencedDocument = Schema.Schema.Type<typeof ReferencedDocument>

/**
 * One answer per reference asked, in the same order. "missing" is an id the caller cannot find: the
 * tenant does not have it, or it belongs to a legal entity the caller may not read. "denied" is a type
 * whose owner refuses the caller, existing or not.
 */
export const DocumentReference = Schema.Struct({
  type: Schema.String,
  id: Uuid,
  access: Schema.Literals(["shown", "denied", "missing", "unsupported"]),
  document: Schema.NullOr(ReferencedDocument),
})

export type DocumentReference = Schema.Schema.Type<typeof DocumentReference>

/**
 * Where a serial went: its item, its state, and, for a unit issued by a delivery, that delivery and
 * its customer. `delivery` is "denied" when Sales would not show the caller the delivery.
 */
export const SerialTrace = Schema.Struct({
  /** The unit, as the search of Ctrl K gives it: two items can have the same serial. */
  id: Uuid,
  itemId: Uuid,
  sku: Schema.String,
  itemName: Schema.String,
  serial: Schema.String,
  status: Schema.Literals(["in_stock", "issued", "returned_to_supplier", "missing", "renamed"]),
  warehouseId: Schema.NullOr(Uuid),
  warehouseName: Schema.NullOr(Schema.String),
  /** What last brought it into stock, with its number, its supplier, and its date where the caller may read them. */
  received: DocumentReference,
  issuedBy: Schema.NullOr(Schema.Struct({ type: Schema.String, id: Uuid })),
  delivery: Schema.Literals(["none", "shown", "denied"]),
  deliveryNumber: Schema.NullOr(Schema.String),
  deliveryDate: Schema.NullOr(CalendarDate),
  customerId: Schema.NullOr(Uuid),
  customerName: Schema.NullOr(Schema.String),
})

export type SerialTrace = Schema.Schema.Type<typeof SerialTrace>

export const PipelineInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Uuid,
})

/** The stages of Order-to-Cash, then of Procure-to-Pay, as the Yard shows them. */
export const ReceivableStage = Schema.Literals([
  "quotation",
  "order",
  "delivered",
  "invoiced",
  "paid",
])

export const PayableStage = Schema.Literals(["ordered", "received", "billed", "paid"])

/** Money of one currency; currencies are never added up. Null when Accounting would not tell it. */
export const StageValue = Schema.Struct({
  currency: Schema.NullOr(Schema.String),
  amount: Schema.String,
})

export type StageValue = Schema.Schema.Type<typeof StageValue>

/**
 * How many documents are at a stage, the date of the oldest one (not the age: the reader dates it),
 * and what they are worth: before tax until something is invoiced (all of a quotation or order, then
 * what is delivered or received and not billed), then with tax (what is open, then the total).
 */
export const PipelineStage = Schema.Struct({
  stage: Schema.Union([ReceivableStage, PayableStage]),
  count: Schema.Int,
  oldestDate: Schema.NullOr(CalendarDate),
  values: Schema.Array(StageValue),
})

export type PipelineStage = Schema.Schema.Type<typeof PipelineStage>

export const Pipeline = Schema.Struct({
  legalEntityId: Uuid,
  receivable: Schema.Array(PipelineStage),
  payable: Schema.Array(PipelineStage),
})

export type Pipeline = Schema.Schema.Type<typeof Pipeline>

/** A stage by side, because both sides end in "paid". */
export const StageRef = Schema.Union([
  Schema.Struct({ side: Schema.Literal("receivable"), stage: ReceivableStage }),
  Schema.Struct({ side: Schema.Literal("payable"), stage: PayableStage }),
])

export const StageDocumentsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Uuid,
  at: StageRef,
  limit: Schema.optionalKey(
    Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  ),
})

/**
 * The documents at a stage, the oldest first, and the newest first for "paid". `date` and `value` are
 * what the stage counts by; the reference has the number, party, and total of the document.
 */
export const StageDocuments = Schema.Struct({
  documents: Schema.Array(
    Schema.Struct({
      date: Schema.NullOr(CalendarDate),
      value: StageValue,
      reference: DocumentReference,
    }),
  ),
  more: Schema.Boolean,
})

export type StageDocuments = Schema.Schema.Type<typeof StageDocuments>

export const LookupInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  number: TrimmedText(64),
})

/**
 * A document with exactly the number asked for. It says where to open the document, not that the
 * caller may: opening it is authorized again by the module that owns it.
 */
export const LookupCandidate = Schema.Struct({
  type: DocumentNodeType,
  id: Uuid,
  number: Schema.String,
  legalEntityId: Uuid,
})

export type LookupCandidate = Schema.Schema.Type<typeof LookupCandidate>

export const Lookup = Schema.Struct({ candidates: Schema.Array(LookupCandidate) })

export type Lookup = Schema.Schema.Type<typeof Lookup>

export const CustomerPositionInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  legalEntityId: Uuid,
  customerId: Uuid,
  /** The day on which money is due or overdue. */
  asOf: CalendarDate,
})

/** An amount that can be on either side. */
const Balance = Schema.String

/** Everything a customer and a legal entity still owe each other (ADR-0228). Amounts of orders are before tax. */
export const CustomerPosition = Schema.Struct({
  customerId: Uuid,
  partyId: Schema.NullOr(Uuid),
  legalEntityId: Uuid,
  asOf: CalendarDate,
  /** The legal entity's own currency: of the money, and of an order without another one. */
  currency: Schema.NullOr(Schema.String),
  /** The orders for which somebody still has to do something, the oldest first. */
  orders: Schema.Array(
    Schema.Struct({
      orderId: Uuid,
      number: Schema.NullOr(Schema.String),
      currency: Schema.NullOr(Schema.String),
      toDeliver: FinancialMajorAmount,
      /** Delivered, and charged only after the customer proves it. */
      toProve: FinancialMajorAmount,
      /** Charged and not invoiced; null when the caller may not read invoices. */
      toInvoice: Schema.NullOr(FinancialMajorAmount),
      /** Invoiced and not charged any more, such as after a return. */
      toCredit: Schema.NullOr(FinancialMajorAmount),
      /** Money asked before the invoice; null without a request, or when the caller may not read payments. */
      advances: Schema.NullOr(
        Schema.Struct({
          requested: FinancialMajorAmount,
          waiting: FinancialMajorAmount,
          dueOn: Schema.NullOr(CalendarDate),
        }),
      ),
      lines: Schema.Array(LineObligation.mapFields(Struct.omit(["chargeable"]))),
    }),
  ),
  /** Returns that wait for a decision or for goods. */
  returns: CustomerObligations.fields.returns,
  /** Null when the caller may not read invoices and payments, or the customer is no party yet. */
  money: Schema.NullOr(
    Schema.Struct({
      notDue: Balance,
      overdue: Balance,
      /** Credit notes and payments that settle nothing yet, below zero. */
      unapplied: Balance,
      /** Advances that no invoice has used, below zero. */
      advances: Balance,
      /** What the customer owes after all that; below zero is owed to the customer. */
      balance: Balance,
      documents: Schema.Array(OpenItem.mapFields(Struct.omit(["partyId"]))),
      unused: Schema.Array(
        Schema.Struct({
          paymentId: Uuid,
          number: Schema.String,
          purpose: PaymentPurpose,
          paymentDate: CalendarDate,
          left: FinancialMajorAmount,
          /** The order an advance is for. */
          orderId: Schema.NullOr(Uuid),
        }),
      ),
    }),
  ),
})

export type CustomerPosition = Schema.Schema.Type<typeof CustomerPosition>

export type CommonFailure =
  | AuthorizationDenied
  | DatabaseFailure
  | EventIdempotencyConflict
  | ReplicaConsistencyFailure
  | Schema.SchemaError

/**
 * Read port over the document chains of Order-to-Cash and Procure-to-Pay (ADR-0107). It joins what
 * the owning modules already expose; every read is authorized by the module that owns the document.
 */
export const CorrespondentsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  /** One address as a letter shows it; capitals do not count. */
  email: TrimmedText(320).check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/)),
})

/** Who writes from an address (ADR-0317). */
export const Correspondents = Schema.Struct({
  ...FoundPartyContacts.fields,
  /** Those with this address, and those whose contact has it. */
  customers: Schema.Array(FoundCustomer),
  /** What the caller may not read, so an empty list is no answer. */
  denied: Schema.Array(Schema.Literals(["party.party", "sales.customer"])),
})

export type Correspondents = Schema.Schema.Type<typeof Correspondents>

export interface DocumentsService {
  /** Who an address belongs to, for a letter. A caller who may read neither kind is denied. */
  readonly correspondents: (
    input: Schema.Codec.Encoded<typeof CorrespondentsInput>,
  ) => Effect.Effect<Correspondents, CommonFailure>
  /** Where a serial went, for a warranty claim: item, state, delivery, and customer. */
  readonly serialLookup: (
    input: Schema.Codec.Encoded<typeof SerialLookupInput>,
  ) => Effect.Effect<ReadonlyArray<SerialTrace>, CommonFailure>
  /** Everything one lot of an item went through, or null when there is no such lot. */
  readonly lotTrace: (
    input: Schema.Codec.Encoded<typeof LotTraceInput>,
  ) => Effect.Effect<LotTrace | null, CommonFailure>
  readonly chain: (
    input: Schema.Codec.Encoded<typeof ChainInput>,
  ) => Effect.Effect<DocumentChain, DocumentNotFound | CommonFailure>
  /**
   * The documents of the caller's tenant whose number is exactly this, from every owner the caller
   * may read. An owner the caller may not read adds nothing; a caller who may read none is denied.
   */
  readonly lookup: (
    input: Schema.Codec.Encoded<typeof LookupInput>,
  ) => Effect.Effect<Lookup, CommonFailure>
  /** The number, party, and amount of documents that approvals, situations, or tickets point at. */
  readonly references: (
    input: Schema.Codec.Encoded<typeof ReferencesInput>,
  ) => Effect.Effect<ReadonlyArray<DocumentReference>, CommonFailure>
  /** What a customer and a legal entity still owe each other, in goods and in money. */
  readonly customerPosition: (
    input: Schema.Codec.Encoded<typeof CustomerPositionInput>,
  ) => Effect.Effect<CustomerPosition, CustomerNotFound | CommonFailure>
  /** Counts and the oldest document date per stage for one legal entity, read once per owner. */
  readonly pipeline: (
    input: Schema.Codec.Encoded<typeof PipelineInput>,
  ) => Effect.Effect<Pipeline, CommonFailure>
  /** The documents behind one stage's count. */
  readonly stageDocuments: (
    input: Schema.Codec.Encoded<typeof StageDocumentsInput>,
  ) => Effect.Effect<StageDocuments, CommonFailure>
}

export const DocumentsService = Context.Service<DocumentsService>("tumaata/DocumentsService")
