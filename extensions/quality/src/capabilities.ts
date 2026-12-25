// Deny by default: a tenant administrator must grant each capability before it takes effect. Who
// inspects also needs `inventory.stock_condition.inspect`, which changes the condition of the stock.
export const QualityCapabilities = {
  ruleConfigure: "quality.rule.configure",
  inspectionRead: "quality.inspection.read",
  inspectionPerform: "quality.inspection.perform",
  /** What an approval step of `quality.inspection_release` can ask of the second function. */
  inspectionRelease: "quality.inspection.release",
  /** For the tenant, because a lot can be with the customers of every legal entity. */
  recallRead: "quality.recall.read",
  /** Open a recall, and add lots to it. */
  recallOpen: "quality.recall.open",
  /** Record who was told and what they answered. */
  recallContact: "quality.recall.contact",
  recallClose: "quality.recall.close",
} as const
