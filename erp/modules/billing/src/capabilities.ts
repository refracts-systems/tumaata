// Deny by default: a tenant administrator must grant each capability before it takes effect.
export const BillingCapabilities = {
  customerInvoiceCreate: "billing.customer_invoice.create",
  creditNoteCreate: "billing.credit_note.create",
  supplierBillCreate: "billing.supplier_bill.create",
  billToleranceConfigure: "billing.bill_tolerance.configure",
  documentRead: "billing.document.read",
  settlementApply: "billing.settlement.apply",
  importedArtifactImport: "billing.imported_artifact.import",
  openingItemLoad: "billing.opening_item.load",
  documentTemplateDesign: "billing.document_template.design",
  documentTemplatePublish: "billing.document_template.publish",
  printLayoutConfigure: "billing.print_layout.configure",
} as const
