export { InventoryCapabilities } from "./src/capabilities.ts"

export {
  InventoryAdjustStockAction,
  InventoryStockCorrectedEvent,
  InventoryTypedActionCatalog,
  InventoryTypedEventCatalog,
  StockCorrectedEventPayload,
} from "./src/catalog.ts"

export {
  AdjustStockInput,
  CompleteStockTransferInput,
  ConfirmStockTransferInput,
  CreateItemInput,
  CreateStockTransferInput,
  CreateWarehouseInput,
  FulfillReservationInput,
  InventoryService,
  Item,
  ListItemsInput,
  ListStockBalancesInput,
  ListStockMovementsInput,
  ListStockReservationsInput,
  ListStockTransfersInput,
  ListWarehousesInput,
  ReceiveStockInput,
  ReleaseReservationInput,
  ReserveStockInput,
  StockBalance,
  StockCorrection,
  StockMovement,
  ListedStockMovement,
  StockMovementKind,
  StockReservation,
  StockReservationStatus,
  StockTransfer,
  StockTransferLine,
  StockTransferStatus,
  UnitOfMeasure,
  Warehouse,
} from "./src/contract.ts"

export type {
  InventoryService as InventoryServiceContract,
  Item as ItemType,
  StockBalance as StockBalanceType,
  StockCorrection as StockCorrectionType,
  StockMovement as StockMovementType,
  StockReservation as StockReservationType,
  StockTransfer as StockTransferType,
  StockTransferLine as StockTransferLineType,
  Warehouse as WarehouseType,
} from "./src/contract.ts"

export {
  InventoryReferenceNotFound,
  InventoryUnitOfMeasureMismatch,
  InventoryWarehouseLegalEntityMismatch,
  ItemAlreadyExists,
  StockCorrectionIdempotencyConflict,
  StockReservationIdempotencyConflict,
  StockReservationInvalidState,
  StockReservationLegalEntityMismatch,
  StockReservationNotFound,
  StockTransferDifferentLegalEntity,
  StockTransferDuplicateItem,
  StockTransferInvalidState,
  StockTransferItemNotFound,
  StockTransferNotFound,
  StockTransferSameWarehouse,
  StockTransferWarehouseNotFound,
  StockUnavailable,
  ReturnedStockNotIssued,
  WarehouseAlreadyExists,
  WarehouseBranchNotFound,
  WarehouseLegalEntityNotFound,
} from "./src/errors.ts"

export { InventoryLive, makeInventoryService, makeInventoryTestLayer } from "./src/layers.ts"

export { InventoryModule } from "./manifest.ts"

export {
  CountStockInput,
  IssueValuedStockInput,
  OpeningRevaluation,
  OpeningStockInput,
  OpeningStockLine,
  OpeningStockLoad,
  ReceiveValuedStockInput,
  RegisterProductItemInput,
  StockKeepingService,
  StockSource,
  StockValuation,
  ValuationReportInput,
  ValuedStockMovement,
} from "./src/stock-keeping-contract.ts"

export type { OpeningStockProblem } from "./src/opening-stock-check.ts"

export type {
  OpeningStockLoad as OpeningStockLoadType,
  StockKeepingService as StockKeepingServiceContract,
  StockValuation as StockValuationType,
  ValuedStockMovement as ValuedStockMovementType,
} from "./src/stock-keeping-contract.ts"

export {
  OpeningStockAlreadyLoaded,
  OpeningStockConflict,
  OpeningStockInTransitNotCarried,
  OpeningStockLotTrackingUnsupported,
  OpeningStockReservationsNotCarried,
  StockNotStockable,
  StockValuationUnavailable,
} from "./src/errors.ts"

export { StockKeepingLive } from "./src/stock-keeping.ts"

export {
  ItemTracking,
  ListLotsInput,
  LookupSerialInput,
  FindSerialsInput,
  type FoundSerials,
  CorrectedLot,
  CorrectLotInput,
  RenewLotInput,
  LotNearDate,
  LotFacts,
  LotExpiryFilter,
  LotStock,
  LotProposal,
  LotStockPage,
  ProposeLotsInput,
  SerialRecord,
  SetItemTrackingInput,
  StockIdentity,
  type ArrivedStock,
  StockArrivalCheck,
  StockCondition,
  UnusableCondition,
  TrackingCode,
} from "./src/stock-keeping-contract.ts"

export {
  CloseStockDayInput,
  GetStockDaysInput,
  makeStockDayService,
  ReopenStockDayInput,
  StockDayChange,
  StockDays,
  StockDayService,
  StockDaysLive,
} from "./src/stock-days.ts"

export {
  ItemTrackingLocked,
  LotNotOnHold,
  LotOnHold,
  StockConditionChangeConflict,
  StockConditionReasonUnknown,
  StockDayClosed,
  StockDayInvalid,
  StockIdentityCountDiffers,
  StockIdentityWorkOpen,
  LotExpired,
  LotRetestDue,
  TrackedIdentityInvalid,
  TrackedIdentityRequired,
  TrackedIdentityUnavailable,
} from "./src/errors.ts"

export {
  ChangedStockCondition,
  ChangeStockConditionInput,
  HeldLot,
  HoldLotInput,
  ListStockConditionChangesInput,
  ListStockConditionReasonsInput,
  ReleasedLot,
  ReleaseLotInput,
  SetStockConditionReasonInput,
  StockConditionReason,
  makeStockConditionService,
  StockConditionService,
  StockConditionsLive,
} from "./src/stock-conditions.ts"

export { InspectionClaims } from "./src/inspection-claims.ts"

export { StockConditionChange } from "./src/condition-changes.ts"

export {
  AssignIdentityInput,
  IdentityAssignment,
  IdentityAssignmentService,
  IdentityAssignmentsLive,
  ListIdentityAssignmentsInput,
  makeIdentityAssignmentService,
} from "./src/identity-assignments.ts"

export { ItemNamesFollowProductsLive } from "./src/item-names.ts"

export { InventoryGrantWarehousesLive } from "./src/grant-warehouses.ts"

export { MovementPage, StockLists, StockListsLive, StockPage } from "./src/stock-lists.ts"

export { inventoryListViews } from "./src/list-views.ts"
