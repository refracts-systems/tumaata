import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  InstantString,
  Uuid,
  PositiveQuantity,
  NonNegativeQuantity,
  DottedName,
  TrimmedText,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { PostEntryFailure } from "../../accounting/mod.ts"
import type { ProductNotFound } from "../../product/mod.ts"
import type { Item } from "./contract.ts"
import { StockCondition, UnusableCondition } from "./stock-condition.ts"
import { StockIdentity, TrackingCode } from "./stock-identity.ts"
import type { CheckedOpeningLine, CheckOpeningStockInput } from "./opening-stock-check.ts"
import { revaluationApproved } from "./opening-stock-rules.ts"
import type {
  InventoryReferenceNotFound,
  LotExpired,
  LotRetestDue,
  StockDayClosed,
  OpeningStockAlreadyLoaded,
  OpeningStockConflict,
  OpeningStockInTransitNotCarried,
  OpeningStockLotTrackingUnsupported,
  OpeningStockReservationsNotCarried,
  ItemTrackingLocked,
  StockNotStockable,
  ReturnedStockNotIssued,
  StockUnavailable,
  StockValuationUnavailable,
  TrackedIdentityInvalid,
  TrackedIdentityRequired,
  TrackedIdentityUnavailable,
} from "./errors.ts"

const Quantity = PositiveQuantity
const SourceType = DottedName
const ScopedInput = { principal: Principal, tenantId: Uuid }

/** The business document that moved stock; one document moves an item at most once. */
export const StockSource = Schema.Struct({ type: SourceType, id: Uuid })

const uniqueItems = <T extends { readonly itemId: string }>(lines: ReadonlyArray<T>) =>
  new Set(lines.map((line) => line.itemId)).size === lines.length

const DocumentLines = <S extends Schema.Top>(line: S) =>
  Schema.Array(line)
    .check(Schema.isMinLength(1))
    .check(
      Schema.makeFilter(
        // SAFETY: every caller passes a line schema that declares itemId, which `uniqueItems` reads.
        (lines) => uniqueItems(lines as ReadonlyArray<{ readonly itemId: string }>),
        {
          expected: "each item appears once per stock document",
        },
      ),
    )

/** Lines of a document that covers several orders, which can ask for one item more than once (INV-VAL-4). */
const MovedLines = <S extends Schema.Top>(line: S) =>
  Schema.Array(line).check(Schema.isMinLength(1))

export { StockIdentity, TrackingCode } from "./stock-identity.ts"

export { StockCondition, UnusableCondition } from "./stock-condition.ts"

export const ItemTracking = Schema.Literals(["none", "lot", "serial"])

export const RegisterProductItemInput = Schema.Struct({
  ...ScopedInput,
  productId: Uuid,
  /** The tracking mode a new item starts with; an existing item keeps its own. */
  tracking: Schema.optionalKey(ItemTracking),
})

export const SetItemTrackingInput = Schema.Struct({
  ...ScopedInput,
  itemId: Uuid,
  tracking: ItemTracking,
})

export const LookupSerialInput = Schema.Struct({ ...ScopedInput, serial: TrackingCode })

/** A serial, or a part of one as it can still be read on a torn label. */
export const FindSerialsInput = Schema.Struct({
  ...ScopedInput,
  text: TrackingCode,
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })),
})

/** Where a serial unit is and what issued it; the document's owner says who it went to. */
export const SerialRecord = Schema.Struct({
  id: Uuid,
  itemId: Uuid,
  sku: Schema.String,
  itemName: Schema.String,
  serial: Schema.String,
  status: Schema.Literals(["in_stock", "issued", "returned_to_supplier", "missing", "renamed"]),
  /** Whether a unit in stock may be used (ADR-0197). */
  condition: StockCondition,
  warehouseId: Schema.NullOr(Uuid),
  warehouseName: Schema.NullOr(Schema.String),
  /** The document that last brought the unit into stock. */
  receivedBy: StockSource,
  issuedBy: Schema.NullOr(StockSource),
  issuedAt: Schema.NullOr(InstantString),
  /**
   * The assignment that first named this unit while it was on hand (ADR-0196): nothing is known of
   * it from before. Null when the unit was received by its serial.
   */
  knownFrom: Schema.NullOr(
    Schema.Struct({
      assignmentId: Uuid,
      number: Schema.Int,
      assignedAt: InstantString,
      /** What the unit was called until then, such as its lot, or null when it had no name. */
      replaces: Schema.NullOr(StockIdentity),
    }),
  ),
})

export type SerialRecord = Schema.Schema.Type<typeof SerialRecord>

export interface FoundSerials {
  /** The same number first, then those that start with the text, then the others. */
  readonly units: ReadonlyArray<
    Pick<SerialRecord, "id" | "itemId" | "itemName" | "serial" | "status" | "issuedBy">
  >
  /** More units fit: only a longer part tells them apart. */
  readonly more: boolean
}

/** "expiring" is still in date and expires within this many days of the business date. */
export const expiringWithinDays = 60

export const LotExpiryFilter = Schema.Literals(["expired", "expiring"])

export const ListLotsInput = Schema.Struct({
  ...ScopedInput,
  itemId: Schema.optionalKey(Uuid),
  warehouseId: Schema.optionalKey(Uuid),
  expiry: Schema.optionalKey(LotExpiryFilter),
  /** Lots that have to be tested again on this day or earlier. */
  retestBy: Schema.optionalKey(CalendarDate),
  /** Lots that a supplier calls so, as a recall names them. */
  supplierLot: Schema.optionalKey(TrackingCode),
  businessDate: Schema.optionalKey(CalendarDate),
  limit: Schema.optionalKey(
    Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  ),
}).check(
  Schema.makeFilter((input) => input.expiry === undefined || input.businessDate !== undefined, {
    expected: "a business date when lots are filtered by expiry",
  }),
)

/** What is known of a lot besides its code; it is the same in every warehouse (ADR-0217). */
export const LotFacts = Schema.Struct({
  expiryDate: Schema.NullOr(CalendarDate),
  producedOn: Schema.NullOr(CalendarDate),
  /** The last day it may leave without being tested again (ADR-0226). */
  retestOn: Schema.NullOr(CalendarDate),
  /** What the supplier calls the lot, when the code is not theirs. */
  supplierLot: Schema.NullOr(TrackingCode),
})

export const CorrectLotInput = Schema.Struct({
  ...ScopedInput,
  itemId: Uuid,
  code: TrackingCode,
  /** All facts as they should be; null when one is not known. */
  facts: LotFacts,
  reason: TrimmedText(500),
})

const LotCorrections = Schema.Array(
  Schema.Struct({
    before: LotFacts,
    reason: Schema.String,
    /** The document that tested the lot, or null when a person wrote the change. */
    source: Schema.NullOr(StockSource),
    correctedBy: Schema.String,
    correctedAt: Schema.String,
  }),
)

export const CorrectedLot = Schema.Struct({
  lotId: Uuid,
  code: Schema.String,
  itemId: Uuid,
  ...LotFacts.fields,
  /** What the lot was recorded with before each correction, the oldest first. */
  corrections: LotCorrections,
})

/** A lot that was tested again and is good until another day (ADR-0226). */
export const RenewLotInput = Schema.Struct({
  ...ScopedInput,
  itemId: Uuid,
  code: TrackingCode,
  /** The last day it may leave without the next test. */
  retestOn: CalendarDate,
  reason: TrimmedText(500),
  /** The document that tested it. */
  source: Schema.optionalKey(StockSource),
})

export type CorrectedLot = Schema.Schema.Type<typeof CorrectedLot>

/**
 * What a warehouse holds of one lot. `reserved` counts only reservations that name the lot; a
 * reservation of a quantity alone is on the item's balance (INV-TRK-5).
 */
export const LotStock = Schema.Struct({
  lotId: Uuid,
  code: Schema.String,
  itemId: Uuid,
  sku: Schema.String,
  itemName: Schema.String,
  unitOfMeasure: Schema.String,
  warehouseId: Uuid,
  warehouseName: Schema.String,
  onHand: PositiveQuantity,
  reserved: NonNegativeQuantity,
  /** On hand and not usable (ADR-0197). */
  inspection: NonNegativeQuantity,
  blocked: NonNegativeQuantity,
  ...LotFacts.fields,
  /** The condition the lot is held in everywhere, or null when it is not on hold. */
  heldIn: Schema.NullOr(UnusableCondition),
})

export const LotStockPage = Schema.Struct({ lots: Schema.Array(LotStock), more: Schema.Boolean })

export type LotStockPage = Schema.Schema.Type<typeof LotStockPage>

export const LotsNearDateInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  on: CalendarDate,
})

/** Usable units of a lot in one warehouse that soon may not leave, or already may not (ADR-0227). */
export const LotNearDate = Schema.Struct({
  warehouseId: Uuid,
  warehouseName: Schema.String,
  lotId: Uuid,
  code: Schema.String,
  itemId: Uuid,
  itemName: Schema.String,
  unitOfMeasure: Schema.String,
  /** On hand, and neither in inspection nor blocked. */
  quantity: PositiveQuantity,
  /** Which of its dates stops the lot first. */
  reason: Schema.Literals(["expiry", "retest"]),
  /** The last day on which it may leave. */
  stopsOn: CalendarDate,
  /** Days until then; below zero when that day has passed. */
  daysLeft: Schema.Int,
})

export type LotNearDate = Schema.Schema.Type<typeof LotNearDate>

export const ProposeLotsInput = Schema.Struct({
  ...ScopedInput,
  warehouseId: Uuid,
  /** The day the goods leave. */
  on: CalendarDate,
  /** How many days after that day a lot must still be in date, as a customer can ask. */
  daysLeft: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3650 }))),
  lines: DocumentLines(Schema.Struct({ itemId: Uuid, quantity: PositiveQuantity })).check(
    Schema.isMaxLength(200),
  ),
})

/** Which lots to take, the first to expire first (ADR-0213). It holds nothing for anybody. */
export const LotProposal = Schema.Struct({
  warehouseId: Uuid,
  /** A lot that expires before this day is not proposed. */
  goodUntil: CalendarDate,
  lines: Schema.Array(
    Schema.Struct({
      itemId: Uuid,
      quantity: PositiveQuantity,
      tracking: Schema.Literals(["none", "lot", "serial"]),
      lots: Schema.Array(
        Schema.Struct({
          code: TrackingCode,
          expiryDate: Schema.NullOr(CalendarDate),
          retestOn: Schema.NullOr(CalendarDate),
          quantity: PositiveQuantity,
        }),
      ),
      /** What the lots do not cover; null for an item without lots. */
      short: Schema.NullOr(NonNegativeQuantity),
      /** Free lots that expire too early, or that have to be tested again before they leave. */
      passedOver: Schema.Array(
        Schema.Struct({
          code: TrackingCode,
          expiryDate: Schema.NullOr(CalendarDate),
          retestOn: Schema.NullOr(CalendarDate),
          free: PositiveQuantity,
        }),
      ),
    }),
  ),
})

export type LotProposal = Schema.Schema.Type<typeof LotProposal>

export const TraceLotInput = Schema.Struct({ ...ScopedInput, itemId: Uuid, code: TrackingCode })

/** Where a lot came from, what is left, and which documents took the rest, oldest first (ADR-0210). */
export const LotTrace = Schema.Struct({
  lotId: Uuid,
  code: Schema.String,
  itemId: Uuid,
  sku: Schema.String,
  itemName: Schema.String,
  unitOfMeasure: Schema.String,
  ...LotFacts.fields,
  corrections: LotCorrections,
  heldIn: Schema.NullOr(UnusableCondition),
  stock: Schema.Array(
    Schema.Struct({
      warehouseId: Uuid,
      warehouseName: Schema.String,
      onHand: PositiveQuantity,
      reserved: NonNegativeQuantity,
      inspection: NonNegativeQuantity,
      blocked: NonNegativeQuantity,
    }),
  ),
  moves: Schema.Array(
    Schema.Struct({
      /** The document, transfer, or fulfilled reservation; null for a correction, which has a reason. */
      source: Schema.NullOr(StockSource),
      reason: Schema.NullOr(Schema.String),
      warehouseId: Uuid,
      warehouseName: Schema.String,
      /** Positive when it came in. */
      quantity: Schema.String,
      movedAt: InstantString,
    }),
  ),
  /**
   * Stock on hand that no movement explains: units that got this lot while they were on hand, less units
   * that lost it (ADR-0196). Where they came from is not known here. Null when moves are left out.
   */
  namedOnHand: Schema.NullOr(Schema.String),
  /** False when the caller may read only some warehouses, so the lot can be elsewhere too. */
  everywhere: Schema.Boolean,
  more: Schema.Boolean,
})

export type LotTrace = Schema.Schema.Type<typeof LotTrace>

export const ReceiveValuedStockInput = Schema.Struct({
  ...ScopedInput,
  warehouseId: Uuid,
  postingDate: CalendarDate,
  source: StockSource,
  /** The account role credited for the received value. */
  counterRole: Schema.Literals(["goods_received_not_invoiced", "inventory_adjustment"]),
  /** The party that supplied the goods, for a quality module that keeps its record (ADR-0203). */
  supplierPartyId: Schema.optionalKey(Uuid),
  lines: MovedLines(
    Schema.Struct({
      itemId: Uuid,
      quantity: Quantity,
      unitCost: FinancialMajorAmount,
      identity: Schema.optionalKey(StockIdentity),
    }),
  ),
})

export const IssueValuedStockInput = Schema.Struct({
  ...ScopedInput,
  warehouseId: Uuid,
  postingDate: CalendarDate,
  source: StockSource,
  /**
   * The date of a delivery to a customer: a lot that expired before it is refused (ADR-0140).
   * Returns to suppliers and other issues omit it and may move expired stock.
   */
  deliveredOn: Schema.optionalKey(CalendarDate),
  /** The account role debited for the issued cost. */
  counterRole: Schema.Literals([
    "cost_of_goods_sold",
    "inventory_adjustment",
    "goods_received_not_invoiced",
  ]),
  lines: MovedLines(
    Schema.Struct({
      itemId: Uuid,
      quantity: Quantity,
      /** Removes value at this cost instead of the moving average, as returns to suppliers do. */
      unitCost: Schema.optionalKey(FinancialMajorAmount),
      identity: Schema.optionalKey(StockIdentity),
      /** Issues units that may not be used, such as rejected goods that go back (ADR-0197). */
      condition: Schema.optionalKey(UnusableCondition),
    }),
  ),
})
  // What may not be used never reaches a customer.
  .check(
    Schema.makeFilter(
      ({ deliveredOn, counterRole, lines }) =>
        (deliveredOn === undefined && counterRole !== "cost_of_goods_sold") ||
        lines.every(({ condition }) => condition === undefined),
      { expected: "available stock for a delivery" },
    ),
    Schema.makeFilter(
      ({ lines }) =>
        lines.every((line) =>
          lines.every(
            (other) =>
              other.itemId !== line.itemId ||
              (other.condition === line.condition &&
                (other.unitCost === undefined) === (line.unitCost === undefined)),
          ),
        ),
      { expected: "one condition and one way to value each item" },
    ),
  )

/** Goods a customer sends back, at the cost the delivery issued them with (ADR-0200). */
export const ReceiveReturnedStockInput = Schema.Struct({
  ...ScopedInput,
  warehouseId: Uuid,
  postingDate: CalendarDate,
  source: StockSource,
  /** The document that issued the goods. */
  issue: StockSource,
  lines: MovedLines(
    Schema.Struct({
      itemId: Uuid,
      quantity: Quantity,
      /** Units of this item of the same issue that came back before, whose cost already has. */
      returnedBefore: NonNegativeQuantity,
      identity: Schema.optionalKey(StockIdentity),
    }),
  ),
})

export const CountStockInput = Schema.Struct({
  ...ScopedInput,
  warehouseId: Uuid,
  postingDate: CalendarDate,
  countId: Uuid,
  lines: DocumentLines(
    Schema.Struct({
      itemId: Uuid,
      countedQuantity: NonNegativeQuantity,
      /**
       * Counts only the units in this condition (ADR-0197): blocked goods that were thrown away are
       * a count of zero blocked. Omitted, every unit on hand is counted, and what is short leaves
       * the available stock.
       */
      condition: Schema.optionalKey(UnusableCondition),
      /**
       * For a tracked item: the quantity counted per lot, or the serials found (ADR-0137). Omitted
       * only when nothing was counted.
       */
      identity: Schema.optionalKey(StockIdentity),
      /** Cost for counted gains when the item has no valued stock to average. */
      unitCost: Schema.optionalKey(FinancialMajorAmount),
    }),
  ),
})

const OpeningTracking = Schema.Literals(["none", "lot", "expiry"])

/** The owner's approval of the one-time revaluation of opening stock to moving average. */
export const OpeningRevaluation = Schema.Struct({
  /** Names the adjustment, for example "FIFO to moving average at cutoff". */
  name: TrimmedText(120),
  approvedBy: TrimmedText(120),
  approvedAt: InstantString,
  reference: TrimmedText(200),
})

/**
 * The cutover position of items in one warehouse. Quantities are physical on hand. The source
 * declares what the load does not carry (tracking, reservations, goods in transit), and the load
 * rejects anything other than none, so no source position is dropped unseen (ADR-0118).
 */
export const OpeningStockInput = Schema.Struct({
  ...ScopedInput,
  warehouseId: Uuid,
  /** The opening document id; a retry of the same document returns the recorded load. */
  openingId: Uuid,
  /** The business date the source's quantities and values are as of. */
  cutoffDate: CalendarDate,
  /** Required exactly when a line states a moving-average value. */
  revaluation: Schema.optionalKey(OpeningRevaluation),
  lines: DocumentLines(
    Schema.Struct({
      itemId: Uuid,
      quantity: Quantity,
      /** The line's total value as the source reports it. */
      sourceValue: FinancialMajorAmount,
      /** The line's total value at moving average, when the source values stock another way. */
      movingAverageValue: Schema.optionalKey(FinancialMajorAmount),
      tracking: OpeningTracking,
      /** The lots or serials of a tracked item's stock (ADR-0131); an untracked item takes none. */
      identity: Schema.optionalKey(StockIdentity),
      reservedQuantity: NonNegativeQuantity,
      inTransitQuantity: NonNegativeQuantity,
    }),
  ),
}).check(
  Schema.makeFilter((input) => revaluationApproved(input.revaluation !== undefined, input.lines), {
    expected: "a revaluation approval exactly when a line states a moving-average value",
  }),
)

export const OpeningStockLine = Schema.Struct({
  itemId: Uuid,
  movementId: Uuid,
  quantity: Quantity,
  sourceValue: FinancialMajorAmount,
  /** The value now held: the moving-average value, or the source value when not revalued. */
  value: FinancialMajorAmount,
  /** Signed: the value held less the source value. */
  adjustment: Schema.String,
})

/**
 * The loaded position. `valueToClear` is the source total credited to the migration clearing
 * account; `adjustment` is the approved revaluation difference, posted to inventory adjustment;
 * `journalEntryId` is the opening entry, or null when the stock carries no value.
 */
export const OpeningStockLoad = Schema.Struct({
  legalEntityId: Uuid,
  openingId: Uuid,
  warehouseId: Uuid,
  cutoffDate: CalendarDate,
  journalEntryId: Schema.NullOr(Uuid),
  lines: Schema.Array(OpeningStockLine),
  valueToClear: FinancialMajorAmount,
  adjustment: Schema.String,
  value: FinancialMajorAmount,
})

export type OpeningStockLoad = Schema.Schema.Type<typeof OpeningStockLoad>

export const ValuationReportInput = Schema.Struct({ ...ScopedInput, legalEntityId: Uuid })

export const ValuedStockLine = Schema.Struct({
  itemId: Uuid,
  movementId: Uuid,
  /** Signed: positive for receipts and gains, negative for issues and losses. */
  quantity: Schema.String,
  /** Signed value the movement added to or removed from stock. */
  value: Schema.String,
})

export const ValuedStockMovement = Schema.Struct({
  legalEntityId: Uuid,
  source: StockSource,
  lines: Schema.Array(ValuedStockLine),
  journalEntryId: Schema.NullOr(Uuid),
})

export type ValuedStockMovement = Schema.Schema.Type<typeof ValuedStockMovement>

export const StockValuation = Schema.Struct({
  legalEntityId: Uuid,
  rows: Schema.Array(
    Schema.Struct({ itemId: Uuid, quantity: NonNegativeQuantity, value: FinancialMajorAmount }),
  ),
  totalValue: FinancialMajorAmount,
})

export type StockValuation = Schema.Schema.Type<typeof StockValuation>

/** Goods a document received, before anyone else sees them. */
export type ArrivedStock = {
  readonly principal: Schema.Schema.Type<typeof Principal>
  readonly tenantId: string
  readonly legalEntityId: string
  readonly warehouseId: string
  readonly source: Schema.Schema.Type<typeof StockSource>
  readonly supplierPartyId?: string
  readonly lines: ReadonlyArray<{
    readonly itemId: string
    readonly quantity: string
    readonly identity?: StockIdentity
  }>
}

/** What of it may not be used yet, and the document that will decide. */
export type HeldArrival = {
  readonly itemId: string
  readonly to: Schema.Schema.Type<typeof UnusableCondition>
  readonly reason: string
  readonly source: Schema.Schema.Type<typeof StockSource>
}

/**
 * Says which goods arrive unusable (ADR-0197). It runs in the transaction of the receipt, so a
 * quality module can open its inspection there; without one, everything arrives available.
 */
export const StockArrivalCheck = Context.Reference<
  (arrived: ArrivedStock) => Effect.Effect<ReadonlyArray<HeldArrival>, DatabaseFailure>
>("tumaata/StockArrivalCheck", { defaultValue: () => () => Effect.succeed([]) })

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type MovementFailure =
  | InventoryReferenceNotFound
  | StockDayClosed
  | StockUnavailable
  | TrackedIdentityInvalid
  | TrackedIdentityRequired
  | TrackedIdentityUnavailable
  | StockValuationUnavailable
  | PostEntryFailure
  | CommonFailure

/**
 * Document-driven stock keeping with moving-average valuation (ADR-0100). Each command moves
 * stock, updates valuation, and posts the value through the general ledger in one transaction.
 */
export interface StockKeepingService {
  readonly registerProductItem: (
    input: Schema.Codec.Encoded<typeof RegisterProductItemInput>,
  ) => Effect.Effect<Item, ProductNotFound | StockNotStockable | CommonFailure>
  /** Sets how an unused item is tracked; once it has stock or a movement, an assignment does it. */
  readonly setItemTracking: (
    input: Schema.Codec.Encoded<typeof SetItemTrackingInput>,
  ) => Effect.Effect<
    { readonly itemId: string; readonly tracking: "none" | "lot" | "serial" },
    InventoryReferenceNotFound | ItemTrackingLocked | CommonFailure
  >
  /** The record of a serial in every item that has it, with what issued it. */
  readonly lookupSerial: (
    input: Schema.Codec.Encoded<typeof LookupSerialInput>,
  ) => Effect.Effect<ReadonlyArray<SerialRecord>, CommonFailure>
  /** The units with this text in their serial, of every item, for the same readers as `lookupSerial`. */
  readonly findSerials: (
    input: Schema.Codec.Encoded<typeof FindSerialsInput>,
  ) => Effect.Effect<FoundSerials, CommonFailure>
  /** Lots in stock, the first to expire first; lots without an expiry come last. */
  readonly listLots: (
    input: Schema.Codec.Encoded<typeof ListLotsInput>,
  ) => Effect.Effect<LotStockPage, CommonFailure>
  /** Usable stock of a legal entity whose lots are near their date or past it, the first date first. */
  readonly lotsNearDate: (
    input: Schema.Codec.Encoded<typeof LotsNearDateInput>,
  ) => Effect.Effect<ReadonlyArray<LotNearDate>, CommonFailure>
  /** Corrects the facts of a lot for every warehouse; the same facts again record nothing new. */
  readonly correctLot: (
    input: Schema.Codec.Encoded<typeof CorrectLotInput>,
  ) => Effect.Effect<
    CorrectedLot,
    TrackedIdentityInvalid | TrackedIdentityUnavailable | CommonFailure
  >
  /** Proposes lots for goods that leave, the first to expire first; a person may take others. */
  readonly proposeLots: (
    input: Schema.Codec.Encoded<typeof ProposeLotsInput>,
  ) => Effect.Effect<LotProposal, InventoryReferenceNotFound | CommonFailure>
  /** Follows one lot through the warehouses the caller may read; null when there is no such lot. */
  readonly traceLot: (
    input: Schema.Codec.Encoded<typeof TraceLotInput>,
  ) => Effect.Effect<LotTrace | null, CommonFailure>
  readonly receiveValued: (
    input: Schema.Codec.Encoded<typeof ReceiveValuedStockInput>,
  ) => Effect.Effect<ValuedStockMovement, MovementFailure>
  readonly issueValued: (
    input: Schema.Codec.Encoded<typeof IssueValuedStockInput>,
  ) => Effect.Effect<ValuedStockMovement, MovementFailure | LotExpired | LotRetestDue>
  /**
   * Receives goods back from the document that issued them. They wait in `inspection`, their cost is
   * the one they were issued with, and lots and serials must be those that were issued.
   */
  readonly receiveReturned: (
    input: Schema.Codec.Encoded<typeof ReceiveReturnedStockInput>,
  ) => Effect.Effect<ValuedStockMovement, MovementFailure | ReturnedStockNotIssued>
  readonly countStock: (
    input: Schema.Codec.Encoded<typeof CountStockInput>,
  ) => Effect.Effect<ValuedStockMovement, MovementFailure>
  /**
   * What each opening position of a file names, or why loading it would be refused, in the order of
   * the lines. For an import that rehearses before it loads.
   */
  readonly checkOpeningStock: (
    input: Schema.Codec.Encoded<typeof CheckOpeningStockInput>,
  ) => Effect.Effect<ReadonlyArray<CheckedOpeningLine>, CommonFailure>
  /**
   * Loads the cutover position of a warehouse once (ADR-0118). One journal, dated at the cutoff,
   * debits inventory with the value held and credits the migration clearing account with the
   * source total (ADR-0117); the revaluation difference goes to inventory adjustment. The journal
   * and the load commit together, and a retry returns the recorded load without posting again.
   */
  readonly loadOpeningStock: (
    input: Schema.Codec.Encoded<typeof OpeningStockInput>,
  ) => Effect.Effect<
    OpeningStockLoad,
    | PostEntryFailure
    | InventoryReferenceNotFound
    | OpeningStockAlreadyLoaded
    | StockDayClosed
    | OpeningStockConflict
    | OpeningStockInTransitNotCarried
    | OpeningStockLotTrackingUnsupported
    | OpeningStockReservationsNotCarried
    | TrackedIdentityInvalid
    | TrackedIdentityRequired
    | TrackedIdentityUnavailable
    | CommonFailure
  >
  readonly valuation: (
    input: Schema.Codec.Encoded<typeof ValuationReportInput>,
  ) => Effect.Effect<StockValuation, CommonFailure>
}

export const StockKeepingService = Context.Service<StockKeepingService>(
  "tumaata/StockKeepingService",
)
