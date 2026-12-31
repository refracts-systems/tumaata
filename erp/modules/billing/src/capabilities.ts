// Deny by default: a tenant administrator must grant each capability before it takes effect.
export const BillingCapabilities = {
  customerInvoiceCreate: "billing.customer_invoice.create",
  creditNoteCreate: "billing.credit_note.create",
  supplierBillCreate: "billing.supplier_bill.create",
  missingGoodsClear: "billing.missing_goods.clear",
  missingGoodsApprove: "billing.missing_goods.approve",
  billControlConfigure: "billing.bill_control.configure",
  documentRead: "billing.document.read",
  settlementApply: "billing.settlement.apply",
  importedArtifactImport: "billing.imported_artifact.import",
  openingItemLoad: "billing.opening_item.load",
  documentTemplateDesign: "billing.document_template.design",
  documentTemplatePublish: "billing.document_template.publish",
  customFieldConfigure: "billing.custom_field.configure",
  listViewConfigure: "billing.list_view.configure",
  printLayoutConfigure: "billing.print_layout.configure",
} as const
