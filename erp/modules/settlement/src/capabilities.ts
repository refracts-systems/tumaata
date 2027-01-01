// Deny by default: a tenant administrator must grant each capability before it takes effect.
export const SettlementCapabilities = {
  paymentTermConfigure: "settlement.payment_term.configure",
  paymentTermRead: "settlement.payment_term.read",
  paymentReceive: "settlement.payment.receive",
  paymentMake: "settlement.payment.make",
  paymentApprove: "settlement.payment.approve",
  refundPay: "settlement.refund.pay",
  paymentReverse: "settlement.payment.reverse",
  reportRead: "settlement.report.read",
  bankStatementImport: "settlement.bank_statement.import",
  bankAccountConfigure: "settlement.bank_account.configure",
  cashDrawerConfigure: "settlement.cash_drawer.configure",
  cashCount: "settlement.cash_day.count",
  cashCloseApprove: "settlement.cash_day.approve",
  cashDayReopen: "settlement.cash_day.reopen",
  bankStatementReconcile: "settlement.bank_statement.reconcile",
  /** Changes the views of a list that the company keeps for everybody or for a role. */
  listViewConfigure: "settlement.list_view.configure",
} as const
