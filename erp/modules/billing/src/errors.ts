import * as Schema from "effect/Schema"

import { LookalikeKind } from "./lookalikes.ts"

export class InvoiceIssuanceFactsMissing extends Schema.TaggedError<InvoiceIssuanceFactsMissing>()(
  "InvoiceIssuanceFactsMissing",
  { reason: Schema.Literals(["billing_address", "payment_terms"]) },
) {}

export class InvoiceIssuanceConflict extends Schema.TaggedError<InvoiceIssuanceConflict>()(
  "InvoiceIssuanceConflict",
  {},
) {}

const Uuid = Schema.String.check(Schema.isUUID())

export class BillingDocumentNotFound extends Schema.TaggedError<BillingDocumentNotFound>()(
  "BillingDocumentNotFound",
  { tenantId: Uuid, invoiceId: Uuid },
) {}

/** This id was loaded before with other content, or names another document. */
export class OpeningItemConflict extends Schema.TaggedError<OpeningItemConflict>()(
  "OpeningItemConflict",
  { tenantId: Uuid, invoiceId: Uuid },
) {}

/** Another opening item of the party has this number for the same kind of document. */
export class OpeningItemAlreadyLoaded extends Schema.TaggedError<OpeningItemAlreadyLoaded>()(
  "OpeningItemAlreadyLoaded",
  { tenantId: Uuid, legalEntityId: Uuid, number: Schema.String },
) {}

/** The previous system issued this document, so tumaata has no lines to print or to credit. */
export class DocumentNotIssuedHere extends Schema.TaggedError<DocumentNotIssuedHere>()(
  "DocumentNotIssuedHere",
  { tenantId: Uuid, invoiceId: Uuid },
) {}

/** No retained document has this id in the tenant. */
export class ImportedArtifactNotFound extends Schema.TaggedError<ImportedArtifactNotFound>()(
  "ImportedArtifactNotFound",
  { tenantId: Uuid, artifactId: Uuid },
) {}

/** The source document was retained before with different bytes, filename, type, or invoice. */
export class ImportedArtifactConflict extends Schema.TaggedError<ImportedArtifactConflict>()(
  "ImportedArtifactConflict",
  { tenantId: Uuid, sourceSystem: Schema.String, sourceReference: Schema.String },
) {}

/** The source has no delivered or received quantity left to bill. */
export class NothingToInvoice extends Schema.TaggedError<NothingToInvoice>()("NothingToInvoice", {
  tenantId: Uuid,
  sourceId: Uuid,
}) {}

/** Crediting the line would exceed the quantity it billed, net of earlier credits. */
export class CreditExceedsInvoice extends Schema.TaggedError<CreditExceedsInvoice>()(
  "CreditExceedsInvoice",
  { tenantId: Uuid, invoiceLineId: Uuid, available: Schema.String },
) {}

export class SettlementExceedsOpenAmount extends Schema.TaggedError<SettlementExceedsOpenAmount>()(
  "SettlementExceedsOpenAmount",
  { tenantId: Uuid, invoiceId: Uuid, openAmount: Schema.String, requested: Schema.String },
) {}

/** The same settlement source was applied before with a different amount. */
export class SettlementConflict extends Schema.TaggedError<SettlementConflict>()(
  "SettlementConflict",
  { tenantId: Uuid, invoiceId: Uuid, sourceId: Uuid },
) {}

/** No step of the approval policy covers the payment of this held bill, so nobody could decide it. */
export class BillVariancePolicyMissing extends Schema.TaggedError<BillVariancePolicyMissing>()(
  "BillVariancePolicyMissing",
  { tenantId: Uuid, billId: Uuid, amount: Schema.String },
) {}

/** The bill differs from its order or looks like another one, and nobody has approved paying it. */
export class BillPaymentHeld extends Schema.TaggedError<BillPaymentHeld>()("BillPaymentHeld", {
  tenantId: Uuid,
  invoiceId: Uuid,
}) {}

/** Fewer units of this order line are billed and not here than were asked to be cleared (BIL-MISSING-1). */
export class GoodsNotMissing extends Schema.TaggedError<GoodsNotMissing>()("GoodsNotMissing", {
  tenantId: Uuid,
  purchaseOrderLineId: Uuid,
  missing: Schema.String,
}) {}

/** No step of the approval policy covers clearing missing goods, so nobody could agree. */
export class MissingGoodsPolicyMissing extends Schema.TaggedError<MissingGoodsPolicyMissing>()(
  "MissingGoodsPolicyMissing",
  { tenantId: Uuid, amount: Schema.String },
) {}

/** Nobody has approved this clearing yet; null when its request was withdrawn or closed. */
export class MissingGoodsApprovalRequired extends Schema.TaggedError<MissingGoodsApprovalRequired>()(
  "MissingGoodsApprovalRequired",
  {
    tenantId: Uuid,
    clearingId: Uuid,
    status: Schema.NullOr(Schema.Literals(["pending", "approved", "rejected"])),
  },
) {}

/** A supplier cannot ask for its money before the date of its own bill. */
export class BillDueBeforeItsDate extends Schema.TaggedError<BillDueBeforeItsDate>()(
  "BillDueBeforeItsDate",
  { tenantId: Uuid, billDate: Schema.String, dueDate: Schema.String },
) {}

/** An exception starts today and has to end, so that somebody looks at it again. */
export class BillExceptionPeriodInvalid extends Schema.TaggedError<BillExceptionPeriodInvalid>()(
  "BillExceptionPeriodInvalid",
  { tenantId: Uuid, earliest: Schema.String, latest: Schema.String },
) {}

/** The bill names a line that is not on the order. */
export class BillLineNotOnOrder extends Schema.TaggedError<BillLineNotOnOrder>()(
  "BillLineNotOnOrder",
  {
    tenantId: Uuid,
    purchaseOrderLineId: Uuid,
  },
) {}

/** The orders of one bill belong to one supplier account, which is one supplier in one legal entity. */
export class BillOrdersOfOneSupplier extends Schema.TaggedError<BillOrdersOfOneSupplier>()(
  "BillOrdersOfOneSupplier",
  {
    tenantId: Uuid,
    /** The first order of another supplier account. */
    purchaseOrderId: Uuid,
  },
) {}

/**
 * Another standing bill of this supplier has the number, or looks like this one where the legal entity refuses that
 * (ADR-0259, ADR-0261).
 */
export class SupplierInvoiceAlreadyBilled extends Schema.TaggedError<SupplierInvoiceAlreadyBilled>()(
  "SupplierInvoiceAlreadyBilled",
  {
    tenantId: Uuid,
    partyId: Uuid,
    supplierReference: Schema.String,
    kind: LookalikeKind,
    /** The bill that has it. */
    billId: Uuid,
    number: Schema.String,
  },
) {}

/** The chosen id already names a document of another kind, source, or date. */
export class BillingDocumentIdInUse extends Schema.TaggedError<BillingDocumentIdInUse>()(
  "BillingDocumentIdInUse",
  {
    tenantId: Uuid,
    invoiceId: Uuid,
  },
) {}

/** The return settled nothing that an invoice charged: it is on no invoice, or still waits. */
export class NothingToCredit extends Schema.TaggedError<NothingToCredit>()("NothingToCredit", {
  tenantId: Uuid,
  returnId: Uuid,
}) {}

/** The credit note and the document are not of one party and side, or the day is before one of them. */
export class CreditNotApplicable extends Schema.TaggedError<CreditNotApplicable>()(
  "CreditNotApplicable",
  { tenantId: Uuid, creditNoteId: Uuid, invoiceId: Uuid },
) {}

/** What is due is no longer what the proposal showed; nothing is posted. */
export class CombinedInvoiceChanged extends Schema.TaggedError<CombinedInvoiceChanged>()(
  "CombinedInvoiceChanged",
  { tenantId: Uuid, customerId: Uuid },
) {}
