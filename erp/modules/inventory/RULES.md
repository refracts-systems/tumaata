# Inventory Rules

> **Status:** Current rules owned by the Inventory module (ADR-0123). This file wins over ADR text
> for what the module does now; the ADRs named under each rule record why.
>
> **Does not own:** Posting rules and ledger roles ([`financial-ledger.md`](../../../docs/architecture/financial-ledger.md)),
> item identity (Product, [ADR-0097](../../../docs/decisions/0097-move-product-identity-to-a-product-module.md)), or cross-module consistency
> ([`state-and-consistency.md`](../../../docs/architecture/state-and-consistency.md)).

Each rule has an identifier that the test enforcing it names as `[ID]`, in a comment above the test
or in its title; `tests/architecture/modules.test.ts` fails when a rule has no such test or a test
names an unknown rule. A rule no test enforces says
`unenforced`. Change a rule and its test in the same change.

## Stock

### `INV-STOCK-1` Reservations never exceed available stock

Receiving and reserving are atomic. A reservation above available stock fails with `StockUnavailable`
and changes nothing. A reservation is released or fulfilled exactly once. Available stock is on hand less
what is in inspection, blocked, and reserved (`INV-COND-1`). Reserved stock can be put in inspection or
blocked later; the reservation then stays and cannot be fulfilled (`INV-COND-2`).
Proved by: `tests/stock.proof.ts` ([ADR-0291](../../../docs/decisions/0291-prove-the-pure-money-and-stock-decisions.md)).

### `INV-STOCK-2` Stock is the sum of append-only movements

Movements are never updated or deleted; balances and projections are tenant scoped and derived from
them.

### `INV-STOCK-3` One idempotency key names one request

Reusing an idempotency key for different stock fails. A stock correction and its event are published
in one transaction: a retry returns the recorded correction with one event, and a failed messaging
append rolls the correction back.

### `INV-STOCK-4` Unit-of-measure corrections apply once and keep reservations

A normalized UOM correction is applied once per request and preserves reserved stock.
Proved by: `tests/stock.proof.ts` ([ADR-0291](../../../docs/decisions/0291-prove-the-pure-money-and-stock-decisions.md)).

### `INV-STOCK-5` A warehouse's legal entity and branch bound its stock

A receive validates the warehouse's legal entity when supplied, and branch and legal entity scope
apply to every movement. Transfers never cross legal entities.

### `INV-XFER-1` Transfers move stock only at confirmation and completion

Confirmation deducts every source line and completion adds every destination line, each all or
nothing: one unavailable line rolls back every deduction. Confirming and completing need separate
capabilities.

Phase 5 outcome (2026-11-24): this rule stays on its PostgreSQL transaction (ADR-0124). Its staged
Alchemy model was removed on 2026-11-24; it is in git history at `f157dc5b`.

### `INV-AUTH-1` Inventory capabilities are denied by default

A caller without the capability is denied, and stock adjustment needs its own capability. Which legal
entity a grant reaches is in `INV-ENT-1`.

### `INV-ENT-1` Stock is moved and read in the legal entity of its warehouse

Warehouse, stock, transfer, opening stock, and valuation capabilities can be given for one legal entity
([ADR-0187](../../../docs/decisions/0187-limit-role-grants-to-a-legal-entity.md)), and those that move,
count, hold, or read stock also for one warehouse
([ADR-0199](../../../docs/decisions/0199-compose-access-from-scope-time-and-exception.md)). The entity is the
warehouse's, which no command changes. A command or a list for a warehouse outside the grant is refused,
and a list that names none leaves its rows out. A transfer needs both warehouses to change and one to
see. A limited person is refused, not told, when a warehouse, a reservation, or a transfer does not exist, and a source that already moved stock elsewhere is
not repeated to them. A serial that left belongs to no warehouse, so only a
tenant-wide reader finds it. Items are shared and need a tenant-wide grant.
Enforced by: `requireWarehouse`, `requireReservation`, and `requireTransfer` in `src/postgres.ts`;
`src/stock-keeping.ts`; `tests/chains/limited-ledger-stock-commands.postgres.test.ts`;
`tests/chains/limited-warehouse.postgres.test.ts`.

### `INV-DAY-1` A closed stock day accepts no movement

A legal entity closes its stock days in order
([ADR-0192](../../../docs/decisions/0192-close-stock-days-per-legal-entity.md)). Closing a day closes
every day before it. A receipt or issue of a closed day is refused with `StockDayClosed`, whichever
module asked for it. A valued movement belongs to its posting date;
every other movement belongs to the moment it is written, by the clock of the legal entity. Reservations
are not movements of a day and stay possible. A day that has not begun cannot be closed. Reopening needs
its own capability and a reason, and opens that day and every later one. Each change is kept with who made
it. A close waits for movements that are being written.
Enforced by: the triggers `inventory_refuse_closed_stock_day_trigger` and
`inventory_stock_day_changes_immutable_trigger`; `src/stock-days.ts`;
`tests/chains/stock-day.postgres.test.ts`.

### `INV-LIST-1` The stock list adds up the warehouses that the caller may see

`StockLists.stock` has one row per item for `inventory.stock.read`: what is on hand, promised, held, and free in the warehouses of the
legal entity. Free is on hand without what is promised, in inspection, or blocked. A role for one warehouse gets the stock of
that one. An item that ran out stays; one that never was in these warehouses is left out. It filters by item, warehouse,
tracking, and whether something is free, promised, or held.
Why: [ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `src/stock-lists.ts`; `tests/chains/master-lists.postgres.test.ts`,
`tests/chains/limited-warehouse.postgres.test.ts`.

### `INV-LIST-2` Movements are listed by page and by field

`StockLists.movements` lists the movements in those warehouses, the newest first. They filter by item, warehouse, day, kind, and condition.
A day is the one of the legal entity. The views of both lists follow `BIL-LIST-4`, with `inventory.list_view.configure`.
Why: [ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `src/stock-lists.ts`; `tests/chains/master-lists.postgres.test.ts`,
`tests/chains/limited-warehouse.postgres.test.ts`.

## Valuation

Why: [ADR-0100](../../../docs/decisions/0100-adopt-moving-average-inventory-valuation.md).

### `INV-VAL-1` Stock is valued at moving average per legal entity and item

A receipt adds its quantity at the document's unit cost. An issue removes the moving-average cost
rounded half up to the cent, and the last units take the remaining value, so rounding never strands
value. A deferred database trigger keeps each valuation equal to the sum of its immutable valuation
entries, and the inventory account equals the valuation report.
Enforced by: `src/valuation.ts` (amounts); the deferred constraint triggers
`inventory_valuation_entry_consistency_trigger` and `inventory_item_valuation_consistency_trigger`
and the immutable-entry trigger `inventory_valuation_entries_immutable_trigger`; property tests in
`tests/valuation.test.ts`; `tests/stock-keeping.postgres.test.ts`.

### `INV-VAL-2` Valued moves are document commands

`StockKeepingService` receives, issues, and counts stock for a source document in one transaction:
it locks valuations, then balances, in item order, posts one ledger entry for the document (inventory
against the caller's counter role; counts use `inventory_adjustment`), then writes movements,
valuation, and one valuation entry per item carrying the journal id. A document moves an item at
most once, so a retry returns the recorded movement.

### `INV-VAL-4` An item that a document names twice moves once

A receipt or a delivery for several orders can ask for one item on more than one line, each at its own
price. `receiveValued`, `issueValued`, and `receiveReturned` add up the units, the value, and the lots or serials per item, and
write one movement. A lot that two lines name adds up when they agree on its facts; otherwise, and for a
serial that comes twice, it is refused as repeated (`INV-TRK-1`). Lines of one item have one condition.
Why: [ADR-0281](../../../docs/decisions/0281-let-one-document-cover-several-orders.md).

### `INV-VAL-3` Unvalued stock is not issued at cost

A valued issue that needs more than the valued quantity fails with `StockValuationUnavailable`
instead of inventing a cost.
Enforced by: `src/valuation.ts`; property test in `tests/valuation.test.ts`;
`tests/stock-keeping.postgres.test.ts`.

## Opening stock

Why: [ADR-0117](../../../docs/decisions/0117-load-opening-positions-against-migration-clearing.md),
[ADR-0118](../../../docs/decisions/0118-load-opening-stock-at-cutover-without-lots-or-open-positions.md),
[ADR-0121](../../../docs/decisions/0121-post-opening-stock-against-migration-clearing-in-the-load.md).
These replace ADR-0100 point 4.

### `INV-OPEN-1` Loading opening stock needs the capability

### `INV-OPEN-2` The load carries on-hand stock only

Tracked stock is carried only with its lots or serials on the line (ADR-0131 decision 6): a line the
source declares lot or expiry tracked, without identity, fails with `OpeningStockLotTrackingUnsupported`,
and an item tracked in Inventory with no or wrong identity fails with `TrackedIdentityRequired`,
`TrackedIdentityInvalid`, or `TrackedIdentityUnavailable` (a serial already in stock), before anything
is posted. Declared reservations and goods in transit are rejected rather than dropped.

### `INV-OPEN-3` A revalued line needs an approval

A line that states a moving-average value needs the revaluation approval, and only such a line
carries it; a line without one is held at its source value.

### `INV-OPEN-4` An opening is loaded once

An `openingId` is one approved bundle. Loading it again with the same warehouse, cutoff date,
lines, and lots or serials returns the recorded load and journal without posting again; any change fails with
`OpeningStockConflict`. An item already opened in the warehouse fails with
`OpeningStockAlreadyLoaded`.

### `INV-OPEN-5` The load posts its journal against migration clearing

Inside the load's transaction and before the position writes, the load posts one journal dated at
the cutoff with reference `inventory/inventory.opening_stock_load/<openingId>`: inventory is debited
with the value held, `migration_clearing` is credited with the source total, and the revaluation
difference goes to `inventory_adjustment` (a debit when the value held is lower, a credit when
higher). Zero lines are left out and stock with no value posts nothing. A failure later in the load
rolls the journal back with it.

### `INV-TRK-1` A tracked item moves only with its lot or serial

An item is `none`, `lot`, or `serial` tracked (ADR-0131). `setItemTracking` changes the mode only while the
item has no stock and no movement (`ItemTrackingLocked`); a used item needs an assignment (`INV-TRK-7`).
`receiveValued` and `issueValued` of a lot item need
lots whose quantities add up to the line, and of a serial item exactly as many distinct serials as
units; a missing, mismatched, or repeated identity fails with `TrackedIdentityRequired` or
`TrackedIdentityInvalid`, and an unknown lot, a lot without enough stock, a serial not in stock in
the warehouse, or a serial received while already in stock fails with `TrackedIdentityUnavailable`,
before anything is written. An untracked item takes no identity. A serial is unique per item, always
one unit, and is `in_stock`, `issued`, or `returned_to_supplier` (a purchase return); stock per lot
sums to the item's balance. Valuation is unchanged. A movement of a tracked item written any other
way (a quantity-only receipt, or a reservation fulfilment that names no identity) is refused by the
database (`tracked_item_requires_identity`). Lots and serials held by a reservation are not
available to any of these commands (`INV-TRK-5`), and expiry is checked only where `INV-TRK-6` says.

### `INV-TRK-2` A tracked transfer line names its identity and moves at confirm

Why: [ADR-0137](../../../docs/decisions/0137-move-tracked-stock-through-transfers-counts-and-adjustments.md).
A transfer line of a lot item lists lots with quantities adding up to the line, of a serial item exactly
as many serials as units, and a line of an untracked item lists none; otherwise creating the transfer
fails with `TrackedIdentityRequired` or `TrackedIdentityInvalid`. Confirm moves a tracked line in both
warehouses in one step, with no in-transit state: the lot quantities leave the source balance and join the
destination's, and each serial stays `in_stock` with its warehouse changed. A lot short at the source, or a
serial not in stock there, fails confirm with `TrackedIdentityUnavailable` and nothing is written. Complete
moves only the untracked lines. A transfer posts nothing and valuation does not change.

### `INV-TRK-3` An adjustment of a tracked item names its identity

Why: [ADR-0137](../../../docs/decisions/0137-move-tracked-stock-through-transfers-counts-and-adjustments.md).
An adjustment of a tracked item carries lots adding up to its quantity, or as many serials as units. A
gain may open a lot; a loss takes from lots and serials held in the warehouse. A serial removed by an
adjustment is `missing` and only a `missing` serial can be added back; a new unit enters by a receipt
document. A retry must name the same lots and serials. Without identity an adjustment, a quantity-only
receipt, or a reservation fulfilment of a tracked item fails with `TrackedIdentityRequired`; wrong or
unavailable identity fails with `TrackedIdentityInvalid` or `TrackedIdentityUnavailable`.

### `INV-TRK-4` A count of a tracked item is per lot or by serial

Why: [ADR-0137](../../../docs/decisions/0137-move-tracked-stock-through-transfers-counts-and-adjustments.md).
A count line of a lot item carries the quantity counted per lot, adding up to the counted quantity; a
lot held and not listed counted zero. A serial item's line lists the serials found. Each difference is
written: an item can have one loss and one gain in a count, each valued at moving average. A serial
held and not found becomes `missing`; a serial found that is neither held there nor `missing` fails with
`TrackedIdentityUnavailable`. Identity is omitted only when nothing was counted.

### `INV-TRK-5` A reservation may hold named lots or serials

Why: [ADR-0140](../../../docs/decisions/0140-reserve-stock-by-lot-or-serial-and-enforce-expiry.md).
A reservation of a tracked item may name lots with quantities adding up to it, or as many serials as
units; without identity it holds a quantity, as before. Named stock must be free in the warehouse:
for a lot, what it holds minus what reservations hold; a serial in stock there and held by no
reservation. Otherwise reserving fails with `TrackedIdentityInvalid` or `TrackedIdentityUnavailable`
and nothing is written. Held lots and serials are not available to another reservation, a valued
issue, a transfer, an adjustment, or a count, which fail with `TrackedIdentityUnavailable`; the
database keeps a lot's reserved quantity within its stock and a held serial in stock. A retry with
the same idempotency key must name the same lots or serials (`INV-STOCK-3`). Release frees them.
Fulfilment moves exactly what was held, and naming anything else fails with `TrackedIdentityInvalid`;
a quantity hold of a tracked item names its lots or serials at fulfilment, free in the warehouse, or
fails with `TrackedIdentityRequired`. The HTTP fulfil route takes that identity in an optional body;
an empty body names none. The list of lots (`GET /inventory/lots`) shows as reserved only what named
holds take; a quantity hold is on the item's balance.

### `INV-TRK-6` An expired lot is not delivered or reserved

Why: [ADR-0140](../../../docs/decisions/0140-reserve-stock-by-lot-or-serial-and-enforce-expiry.md).
A lot whose expiry date is before the business date fails with `LotExpired` before anything is
written; on its expiry date it is still in date, and a lot without an expiry never expires. Movements
carry no date of their own, so the caller gives it: a valued issue checks it when given
`deliveredOn` (Order-to-Cash passes the delivery date), and reserving or fulfilling lots needs a
`businessDate`, the tenant's current date. The HTTP reserve and fulfil routes take no date from the
client: they use today in the tenant's default time zone, which `auth` owns. Treating fulfilment as a delivery dated by that business
date is this module's reading of the ADR. Issues without `deliveredOn` (returns to suppliers),
adjustments, counts, and transfers may move expired stock, so it can be removed. The list of lots
uses the same tenant date: "expired" is before it, "expiring" is from it to 60 days after it.

### `INV-TRK-7` An assignment names the stock on hand without moving it

Why: [ADR-0196](../../../docs/decisions/0196-give-stock-on-hand-an-identity.md).
An identity assignment changes how an item that moved before is tracked, and names every unit on hand, in
every warehouse of the tenant, in one transaction. It keeps its number, reason, who counted, and who
posted it, and is never edited. It writes no movement, no value, and no journal. When the units named in a
warehouse are not the units it holds, it fails with `StockIdentityCountDiffers`; a stock count comes first.
A serial named twice, or a lot given two expiry dates, fails with `TrackedIdentityInvalid`.

From lots to serials, or back, each line also says what the same units are called now (`replaces`), and the
lines together replace exactly the lots or serials on hand (`TrackedIdentityInvalid`). Turning tracking off
takes no lines, needs `inventory.stock_identity.clear`, and keeps on the document what every unit was called.
The old names stay readable: a serial becomes `renamed` and says which document did it, and a lot holds
nothing. The document is where a trace continues, because a hold or a recall follows one name at a time.

Active reservations and confirmed transfers of the item are settled first (`StockIdentityWorkOpen` lists
them). A draft transfer does not block it, but its line names no identity, so it can no longer be
confirmed (`TrackedIdentityRequired`). A closed stock day refuses it (`INV-DAY-1`). It covers every legal
entity, so `inventory.stock_identity.assign` is a tenant-wide grant.

Movements from before an item was tracked name no lot or serial, and the list of movements marks them
(`beforeTracking`). The record of a serial says in `knownFrom` which assignment named it and what it
replaced; when it replaced nothing, nothing is known from before. A movement keeps its item locked from the
moment it reads the mode, so a receipt either commits first and makes the count differ, or waits and
needs an identity. The database refuses any change of the mode of a used item but the one its latest
assignment records (`item_tracking_locked`).
Enforced by: `src/identity-assignments.ts`; triggers of the migrations `stock_identity_assignment` and
`stock_identity_modes`;
`tests/chains/stock-identity-assignment.postgres.test.ts`.

## Condition

Why: [ADR-0197](../../../docs/decisions/0197-separate-stock-condition-from-identity-and-place.md).

### `INV-TRK-8` A lot can be followed from where it came to where it went

`traceLot` (`inventory.stock.read`) returns what is left of a lot per warehouse and every document that moved it, the
oldest first: receipts, deliveries, returns, transfers, counts, fulfilled reservations, opening stock, and corrections with
their reason. Movements and stock agree; units that got the lot while they were on hand, or lost it, have no
movement and are given as `namedOnHand`. A caller with a grant for some warehouses sees those, and the answer
says that it is not everywhere. Above 2,000 documents it says that more exist.

Documents adds the numbers and the parties (`lotTrace`): each supplier and customer with what it still has. A
document that the caller may not read is marked and names nobody.
Why: [ADR-0210](../../../docs/decisions/0210-follow-a-lot-from-supplier-to-customer.md).
Enforced by: `src/lot-trace.ts`; `../documents/src/lot-trace.ts`; `tests/chains/lot-serial-tracking.postgres.test.ts`.

### `INV-TRK-9` Lots are proposed by expiry, and a person decides

`proposeLots` (`inventory.stock.read`) answers which lots of a warehouse to take for goods that leave on a day: the
first to expire first, then lots without an expiry, the first known first. It counts only units that are
available and not held by a named reservation. A lot that expires before the day the goods leave, plus
`daysLeft` when the customer wants more, is passed over and named, with what is free of it. `short` is what the
lots do not cover. A quantity hold (`INV-TRK-5`) names no lot, so it does not reduce the proposal.

It reserves and moves nothing. The delivery names its lots as before (`INV-TRK-1`) and checks them again.
Why: [ADR-0213](../../../docs/decisions/0213-propose-the-lots-that-expire-first.md).
Enforced by: `src/lot-proposal.ts`; `tests/reservation-identity.postgres.test.ts`.

### `INV-TRK-10` A lot keeps its facts, and they change only with a reason

A lot is recorded with an expiry date, a production date, and the supplier's own number for it, each when the
receipt that first names it does so. A later receipt, gain, or assignment may repeat them or leave them out. One
that names another value, or a value for a fact that is not known, fails with `TrackedIdentityInvalid`, which
says what is recorded; nothing is written. A lot does not expire before it was made.

`correctLot` (`inventory.lot.correct`, a tenant-wide grant because the lot can be in every warehouse) sets the
facts and keeps what they were, who changed them, and why. The database refuses any other change. The list of
lots finds a lot by the supplier's number, as a recall names it, and the trace shows the corrections. Why:
[ADR-0217](../../../docs/decisions/0217-keep-the-facts-of-a-lot.md). Enforced by: `src/lot-facts.ts`;
`inventory.require_lot_correction`; `tests/lot-facts.postgres.test.ts`.

### `INV-TRK-11` A lot that has to be tested again does not leave before that

A lot can name the last day it may leave without the next test (`retestOn`), which lies between its production
and its expiry. After that day a delivery, a reservation, and a fulfilment that names the lot fail with
`LotRetestDue`, checked where `INV-TRK-6` checks the expiry, and a proposal (`INV-TRK-9`) passes it over. An
expired lot fails with `LotExpired` whether it was tested or not.

`renewLot` (`inventory.lot.renew`, a tenant-wide grant) moves the day forward, never back, and keeps what it
was with a reason and, when a document tested the lot, that document. `GET /inventory/lots?retestBy=` lists the
lots to test. Why: [ADR-0226](../../../docs/decisions/0226-test-a-lot-again-before-it-leaves.md). Enforced by:
`src/lot-facts.ts`; `src/tracking.ts`; `tests/lot-facts.postgres.test.ts`.

### `INV-TRK-12` Usable stock near its last day is told of

`lotsNearDate` (`inventory.stock.read`, `GET /inventory/lots-near-date`) names the units of a legal entity whose lot is
near the day after which it may not leave, or past it: the retest date, or else the expiry. Near is within 30
days, but never before the last third of the time from production, or else from when the lot was first recorded.
Units in inspection or blocked are left out. Situations opens one `lot_date_near` per warehouse, high once a lot is
past its day, and it ends when no such units are left. Why:
[ADR-0227](../../../docs/decisions/0227-tell-of-stock-near-its-last-day.md). Enforced by: `src/lots-near-date.ts`;
`tests/chains/lots-near-date.postgres.test.ts`.

### `INV-TRK-13` A serial is found by any part of it, and never guessed

`findSerials` (`inventory.stock.read`) gives the units whose serial has the text in it, without case and
punctuation: "40-01" finds "KA40-0107", as it can still be read on a torn label. The same number comes first, then
those that start with the text, then the others; of a part that more than 200 units share, 200 are compared. A part
shorter than three letters finds only the same number. Nothing is corrected: a near number is another unit.
`lookupSerial` still needs the exact serial. Both follow `INV-ENT-1`, so a unit that left is found only by a
tenant-wide reader.

Ctrl K asks it with every other list, and adds who a unit was delivered to for a caller who may read that delivery.
Why: [ADR-0300](../../../docs/decisions/0300-search-numbers-and-names-by-asking-every-list.md),
[ADR-0306](../../../docs/decisions/0306-rank-a-search-by-where-it-is-asked.md).
Enforced by: `src/find-serials.ts`; `../documents/src/search.ts`; `tests/chains/lot-serial-tracking.postgres.test.ts`;
`tests/chains/limited-warehouse.postgres.test.ts`.

### `INV-RET-1` Goods of a customer come back at the cost they left with

`receiveReturned` (`inventory.stock.receive`) takes goods back from the document that issued them, in the
same legal entity. Never more comes back than that document issued, and a lot or serial must be one it
issued (`ReturnedStockNotIssued`). The receipt reverses their cost of goods sold. The cost of several
returns adds up to exactly the cost of the issue, however it is split. The goods wait in `inspection`: a
quality rule opens its inspection for them, and without one a person releases them (`INV-COND-1`).
Why: [ADR-0200](../../../docs/decisions/0200-keep-each-sales-obligation-as-its-own-fact.md).

### `INV-COND-1` Only available stock is promised or leaves

Stock on hand is in one of three conditions: `available`, `inspection`, or `blocked`. A balance, of an item
or of a lot, keeps the two unusable quantities, and `available` is the rest, so the three always sum to on
hand. A serial has one condition while it is in stock. Condition says nothing about what the stock is,
where it is, or who it is promised to.

A reservation, a delivery, a fulfilment, and a correction that removes stock take available stock only, and
so do a transfer line and an issue without a `condition`; otherwise they fail with `StockUnavailable` or `TrackedIdentityUnavailable` before anything is
written. The database refuses a direct write that reserves unusable stock (`stock_reservation_condition`),
issues it as available (`stock_balances_condition_check`), changes a condition without a recorded change or
movement (`stock_condition_consistency`), or gives lots or serials another condition than their balance
(`stock_condition_identity`).

A transfer line with a `condition` moves units that may not be used, and they arrive in the same condition.
An issue line with a `condition` takes such units out, as a return of rejected goods to the supplier does;
an issue for a delivery refuses it.

A receipt arrives `available`, unless `StockArrivalCheck` names the item: the units then go to `inspection`
or `blocked` in the transaction of the receipt, with the document that will decide as the source. Nobody
sees them available in between. Without a quality module nothing is named.
Enforced by: `tests/stock.proof.ts` (proof); `src/stock-rules.ts`; `src/tracking.ts`; triggers of the migration `stock_condition`;
`tests/chains/stock-condition.postgres.test.ts`.

### `INV-COND-2` A change of condition is a recorded fact, not a movement

A change has a quantity, the condition before and after, the lots or serials of a tracked item, a reason,
who made it, and the document that asked for it when there is one. It can also carry a code from the
tenant's own list of reasons (`inventory.stock_condition.configure`), which groups reports and has no
behavior; a code that is unknown or inactive fails with `StockConditionReasonUnknown`. A change is never edited, and it writes no
movement, value, or journal, so a closed stock day does not refuse it. The caller gives its id: the same
request again returns the recorded change, and other content fails with `StockConditionChangeConflict`.

A document that inspects stock names itself as the source. Putting stock in `inspection` and taking it out
then needs `inventory.stock_condition.inspect` alone, whatever the answer. The HTTP route takes no source, so
only a module can act for a document. Without one, to hold stock (`inventory.stock_condition.hold`) and to release it to `available`
(`inventory.stock_condition.release`) are two capabilities. Stock can be held although it is reserved. The
answer lists the open reservations that the available stock may not cover; they stay until they are
released, or fulfilled once the stock is available again.

Goods that were thrown away are a stock count of the units still in that condition: a line with
`condition` counts only those, and the shortage leaves at its value with its journal (`INV-VAL-2`). Without
`condition` a line counts everything on hand, and what is short leaves the available stock.

An identity assignment is refused while the item has unusable stock (`StockIdentityWorkOpen`).
Enforced by: `tests/stock.proof.ts` (proof); `src/stock-conditions.ts`; `src/stock-keeping.ts`; `src/identity-assignments.ts`;
`tests/chains/stock-condition.postgres.test.ts`.

### `INV-COND-3` A lot is held in every warehouse at once

One command holds what is available of a lot, in every legal entity, so it needs a tenant-wide grant. A
transfer that is being confirmed is waited for, and the units are held where it put them. The answer has one change per
warehouse and earlier condition, the open reservations that name the lot and cannot be fulfilled, and the
newest 200 issues of the lot by a document or a fulfilled reservation, which is who has the rest. Transfers,
counts, and corrections are not among them. Holding a held lot again changes nothing and gives the same
report.

Units that were not available keep their condition: damaged units, and those that wait for an inspection.
When a hold is replaced by one in the other condition, its units go along.

The hold is a record of its own and stays open until the lot is released. What arrives of the lot while it
is open, by a receipt, a count, a correction, or an assignment, goes to the condition of the hold in the same
transaction, as a recorded change. None of the lot becomes available by a change of condition
(`LotOnHold`), and the database refuses available stock of a held lot (`lot_holds_none_available`).

Releasing a lot also needs a tenant-wide grant. With `to`, every unit in the condition of the hold goes to
that condition in every warehouse. Without it only the hold ends, for a lot with units that are held for
another reason too, and the units are released apart.
Enforced by: `src/stock-conditions.ts`; `tests/chains/stock-condition.postgres.test.ts`.

### `INV-COND-4` Units under inspection leave by the decision about them

An open inspection claims its units (`InspectionClaims`, which the quality module answers). Claimed units
leave `inspection` only by a change that names a document as its source. A change without one, a count of
the units in inspection, an issue, a transfer, and the release of the lot take only what nobody claims;
otherwise they fail with `StockUnavailable`. The claims are read while the balance is locked, so an
inspection that opens at the same time is seen or waits.
Enforced by: `src/inspection-claims.ts`; `tests/chains/stock-condition.postgres.test.ts`.
