import type {
  PurchaseOrder,
  PurchaseOrderDocumentSnapshotInputType,
} from "../../erp/modules/procurement/mod.ts"

const tenantId = "018f0000-0000-7000-8000-000000000001"
const productId = "018f0000-0000-7000-8000-000000000013"
export const confirmedAt = "2026-09-06T00:00:00.000Z"

export const confirmedOrder: PurchaseOrder = {
  id: "018f0000-0000-7000-8000-000000000010",
  tenantId,
  supplierAccountId: "018f0000-0000-7000-8000-000000000011",
  status: "confirmed",
  number: "PO/2026/00001",
  confirmedAt,
  currency: "IDR",
  total: "25.00",
  taxTotal: "2.75",
  grandTotal: "27.75",
  lines: [
    {
      id: "018f0000-0000-7000-8000-000000000012",
      itemId: productId,
      quantity: "2",
      unitPrice: "12.50",
      position: 1,
      unitOfMeasure: "PCS",
      description: null,
      taxCodeId: "018f0000-0000-7000-8000-000000000016",
      netAmount: "25.00",
      taxRate: "11.0000",
      taxAmount: "2.75",
    },
  ],
}

/** What a snapshot of `confirmedOrder` takes from the other modules. */
export const snapshotInput: PurchaseOrderDocumentSnapshotInputType = {
  snapshotId: "018f0000-0000-7000-8000-000000000014",
  capturedAt: confirmedAt,
  legalEntityId: "018f0000-0000-7000-8000-000000000015",
  documentLanguage: null,
  issuer: { name: "PT Pembeli", billingAddress: null, identifiers: [] },
  supplier: {
    name: "PT Vendor",
    billingAddress: null,
    identifiers: [
      {
        provider: "DJP",
        scheme: "NPWP",
        scope: "tax",
        legalEntityId: null,
        value: "0123456789012345",
      },
    ],
  },
  products: [{ id: productId, code: "WIDGET", name: "Widget" }],
}
