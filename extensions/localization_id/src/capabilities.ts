// Deny by default: a tenant administrator must grant each capability before it takes effect.
export const LocalizationIdCapabilities = {
  setupApply: "localization_id.setup.apply",
  taxInvoiceRead: "localization_id.tax_invoice.read",
  taxInvoiceExport: "localization_id.tax_invoice.export",
} as const
