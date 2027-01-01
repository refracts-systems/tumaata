export const ProcurementCapabilities = {
  supplierAccountCreate: "procurement.supplier_account.create",
  purchaseOrderCreate: "procurement.purchase_order.create",
  purchaseOrderDateRecord: "procurement.purchase_order_date.record",
  purchaseOrderConfirm: "procurement.purchase_order.confirm",
  purchaseOrderRead: "procurement.purchase_order.read",
  purchaseOrderCancel: "procurement.purchase_order.cancel",
  purchaseReceiptReceive: "procurement.purchase_receipt.receive",
  supplierPriceConfigure: "procurement.supplier_price.configure",
  supplierPriceRead: "procurement.supplier_price.read",
  purchaseReturnCreate: "procurement.purchase_return.create",
  purchaseOrderApprove: "procurement.purchase_order.approve",
  documentTemplateDesign: "procurement.document_template.design",
  documentTemplatePublish: "procurement.document_template.publish",
  printLayoutConfigure: "procurement.print_layout.configure",
  /** Changes the views of a list that the company keeps for everybody or for a role. */
  listViewConfigure: "procurement.list_view.configure",
} as const
