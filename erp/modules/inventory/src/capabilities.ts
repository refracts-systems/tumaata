export const InventoryCapabilities = {
  warehouseRead: "inventory.warehouse.read",
  warehouseCreate: "inventory.warehouse.create",
  itemRead: "inventory.item.read",
  itemCreate: "inventory.item.create",
  stockRead: "inventory.stock.read",
  stockReceive: "inventory.stock.receive",
  stockAdjust: "inventory.stock.adjust",
  stockReserve: "inventory.stock.reserve",
  stockRelease: "inventory.stock.release",
  stockFulfill: "inventory.stock.fulfill",
  stockTransferCreate: "inventory.stock_transfer.create",
  stockTransferConfirm: "inventory.stock_transfer.confirm",
  stockTransferComplete: "inventory.stock_transfer.complete",
  stockIssue: "inventory.stock.issue",
  stockCount: "inventory.stock.count",
  conditionHold: "inventory.stock_condition.hold",
  conditionRelease: "inventory.stock_condition.release",
  /** Puts stock in inspection for a document and carries out what that document decided. */
  conditionInspect: "inventory.stock_condition.inspect",
  /** Keeps the tenant's own reasons for holding and releasing stock. */
  conditionConfigure: "inventory.stock_condition.configure",
  identityAssign: "inventory.stock_identity.assign",
  /** Ends the traces of an item, so assigning does not include it. */
  identityClear: "inventory.stock_identity.clear",
  /** Changes the expiry and other facts of a lot, in every warehouse. */
  lotCorrect: "inventory.lot.correct",
  /** Lets a lot that was tested again leave until another day, in every warehouse. */
  lotRenew: "inventory.lot.renew",
  stockDayClose: "inventory.stock_day.close",
  stockDayReopen: "inventory.stock_day.reopen",
  openingStockLoad: "inventory.opening_stock.load",
  valuationRead: "inventory.valuation.read",
  /** Changes the views of a list that the company keeps for everybody or for a role. */
  listViewConfigure: "inventory.list_view.configure",
} as const
