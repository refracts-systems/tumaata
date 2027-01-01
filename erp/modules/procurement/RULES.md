# Procurement Rules

> **Status:** Current rules owned by the Procurement module (ADR-0123), moved here from
> `docs/architecture/procurement.md`. This file wins over ADR text for what the module does now.
>
> **Owns:** Procurement domain authority, Supplier Account identity, Purchase Order contracts and
> lifecycle, owner-local correction semantics, transaction and idempotency rules, and the gates for
> receipt, return, invoice matching, events, and Process Studio publication.
>
> **Related documents**
>
> - Canonical architecture: [`docs/architecture/architecture-spec-v4.md`](../../../docs/architecture/architecture-spec-v4.md)
> - State and consistency: [`docs/architecture/state-and-consistency.md`](../../../docs/architecture/state-and-consistency.md)
> - PostgreSQL architecture: [`docs/architecture/postgresql-19-architecture.md`](../../../docs/architecture/postgresql-19-architecture.md)
> - Authorization: [`docs/architecture/authorization.md`](../../../docs/architecture/authorization.md)
> - Integration architecture: [`docs/architecture/integration-architecture.md`](../../../docs/architecture/integration-architecture.md)
> - Process Studio: [`docs/architecture/process-studio.md`](../../../docs/architecture/process-studio.md)
> - P2 document baseline:
>   [`docs/decisions/0036-define-p2-document-and-financial-baseline.md`](../../../docs/decisions/0036-define-p2-document-and-financial-baseline.md)
> - Initial Purchase Order decision:
>   [`docs/decisions/0044-define-procurement-purchase-order-baseline.md`](../../../docs/decisions/0044-define-procurement-purchase-order-baseline.md)
> - Confirmation decision:
>   [`docs/decisions/0045-define-procurement-purchase-order-confirmation.md`](../../../docs/decisions/0045-define-procurement-purchase-order-confirmation.md)
> - Goods Receipt decision:
>   [`docs/decisions/0047-define-procurement-goods-receipt-boundary.md`](../../../docs/decisions/0047-define-procurement-goods-receipt-boundary.md)
> - Domain maturity roadmap: [`../roadmap/domain-maturity.md`](../../../docs/roadmap/domain-maturity.md)

## Identified rules

Each rule has an identifier that the test enforcing it names as `[ID]`, in a comment above the test
or in its title; `tests/architecture/modules.test.ts` fails when a rule has no such test or a test
names an unknown rule. The sections after the rules describe the module around them.

### `PRC-PO-1` A confirmed purchase order is a frozen snapshot

A draft has no confirmation key or time; a confirmed order has both; a cancelled order keeps them.
After confirmation the order, its Supplier Account, number, legal entity, currency, confirmation
identity, lines with their tax terms, total, tax total, grand total, snapshot, and creation time
cannot change, and cancellation (`confirmed -> cancelled`,
idempotent) preserves them.
PostgreSQL enforces these invariants. A cancelled order never reconfirms, and cancelling an order
that has a receipt fails with `PurchaseOrderHasReceipts`.
Enforced by: `tests/order-lifecycle.proof.ts` (proof); `src/order-lifecycle.ts`, the one place that decides confirmation and cancellation for
both stores; `tests/order-lifecycle.test.ts` (state-machine properties);
`tests/order-lifecycle.differential.postgres.test.ts` (memory and PostgreSQL answer one scenario
alike); the PostgreSQL triggers `purchase_order_mutation_trigger`,
`purchase_order_line_mutation_trigger`, `purchase_order_line_terms_mutation_trigger`, and
`purchase_order_total_trigger`.

### `PRC-PO-2` The total is derived exactly from the lines

Quantities are positive integers within `BIGINT`, prices use the exact major-amount boundary, and the
total is `sum(quantity * unit price)` in integer minor units; callers never supply it. It is the amount
before tax, which approvals and their thresholds use; `PRC-PO-5` adds the tax.

### `PRC-PO-3` Confirmation is idempotent and publishes one event

The same confirmation key returns the recorded result and one event; a different key fails, and a
key another order already used fails too (a map in the memory store, the
`purchase_orders_tenant_confirmation_idempotency_key` constraint in PostgreSQL).
The key returns the recorded result only while the order is still confirmed: a retry after
cancellation fails with `PurchaseOrderInvalidState` (`cancelled`) for any key, as in `SAL-ORDER-2`.
The memory store (`makeProcurementTestLayer`) does not apply the approval policy of `PRC-REL-1`:
Approvals has no memory implementation, so approval gating is verified against PostgreSQL only.
Enforced by: `tests/order-lifecycle.proof.ts` (proof); `src/order-lifecycle.ts`; `tests/order-lifecycle.test.ts`;
`tests/order-lifecycle.differential.postgres.test.ts`; the unique constraint above.

### `PRC-NUM-1` A purchase order is numbered when confirmed

`confirmPurchaseOrder` gives the order `PO/<fiscal year>/<value>` from the gapless series of the
legal entity recorded on the order (ADR-0095, `PRC-CUR-1`), in the confirmation transaction: a
rollback returns the value, and a repeated confirmation returns the number already issued. A draft has
none (PostgreSQL rejects a draft with a number), and a new fiscal year restarts at 1. The date of the
number is the UTC date of the confirmation.

### `PRC-CUR-1` A purchase order is stated in its legal entity's base currency

A purchase order and a supplier price state their currency. An order takes the legal entity of its
supplier's relationship when it is drafted, and may state only that legal entity's base currency.
Drafting by either path (`createPurchaseOrder`, `draftPurchaseOrder`), recording a currency,
requesting approval, releasing a draft, and confirming fail with `DocumentCurrencyMismatch` otherwise,
and with `AccountingLegalEntityNotFound` when the legal entity has no accounting configuration.
Accounting answers the check, so each of these needs `accounting.legal_entity.read` as well.

A supplier price may be stated in any currency. A line without a unit price of its own is priced only
from a price stated in the order's currency (`SupplierPriceCurrencyMismatch`), which a price saved
before prices stated one is not.

Orders and prices from before have no currency, and none is guessed. A draft records one with
`setPurchaseOrderCurrency` (`procurement.purchase_order.create`); until then approval, release, and
confirmation fail with `PurchaseOrderCurrencyRequired`. A confirmed or cancelled order from before
stays without one and is replayed, received, returned, and cancelled as before.

PostgreSQL refuses to confirm an order without a currency and a legal entity, and to change its number,
legal entity, or currency after confirmation, also while cancelling.
Why: [ADR-0188](../../../docs/decisions/0188-record-purchase-order-facts-at-issuance.md).
Enforced by: `checkBaseCurrency` in `src/store.ts`, used by `src/postgres.ts`, `src/documents.ts`, and
`src/memory.ts`; the `purchase_order_mutation_trigger` trigger; `tests/currency.postgres.test.ts`.

### `PRC-PO-4` A purchase order outside the tenant is not found

Reads and writes are tenant scoped, and a missing or foreign-tenant order is `PurchaseOrderNotFound`.

### `PRC-PO-5` An order records the position, unit, and estimated tax of its lines

A line takes its position in the order, from 1, and the unit of its product when the order is drafted,
by either path. Its item must be a product (`ProductNotFound`). A line takes its product's default
purchase tax code unless `draftPurchaseOrder` states another; a code that purchases cannot use fails
with `TaxCodeNotFound`. Every read returns the lines by position.
A line can say in at most 200 characters what it is for; the printed order, its e-mail, and the supplier bill
repeat it ([ADR-0231](../../../docs/decisions/0231-say-what-an-order-line-is-for.md)).

Tax computes the net amount, rate, and tax of each line at confirmation, with the rates in force on the
UTC date of the confirmation, and the order records them with `taxTotal` and `grandTotal`. They are an
estimate for the supplier: the bill decides the tax that is due and posts it. A draft records no tax, so
reading one returns null; `draftPurchaseOrder` returns the estimate at the rates of that day.

Drafting, confirming, and releasing therefore need `product.product.read` and `tax.tax_code.read`,
which are tenant-wide (ADR-0187): someone whose purchasing role is limited to one legal entity also
needs a grant with these two reads for the whole tenant.

PostgreSQL refuses to confirm an order with a line that lacks any of these, or whose tax total differs
from its lines. A draft that lacks a position or unit gets them when it is confirmed. An order confirmed
before they were recorded has none, and none is guessed.
Why: [ADR-0188](../../../docs/decisions/0188-record-purchase-order-facts-at-issuance.md).
Enforced by: `src/order-facts.ts`, used by `src/postgres.ts`, `src/documents.ts`, and `src/memory.ts`; the
`purchase_order_mutation_trigger` trigger; `tests/order-facts.postgres.test.ts`.

### `PRC-SUP-1` A Supplier Account needs an active supplier relationship

One Supplier Account is created per active Party supplier relationship; a missing or non-supplier
relationship is rejected, and a missing Supplier Account is reported as such.

### `PRC-AUTH-1` Procurement capabilities are denied by default

Creation, reads, confirmation, and cancellation each need their capability; creating an order also
needs Party relationship-read authority and Accounting's legal-entity read (`PRC-CUR-1`).

### `PRC-READ-1` Replica reads wait and never fall back to the primary

A read waits for the replica to reach the caller's position and fails closed when the wait fails
([ADR-0039](../../../docs/decisions/0039-select-postgresql-wait-for-for-replica-read-your-writes.md)).

### `PRC-DATE-1` The day we asked for and the day a supplier promised are kept apart

`recordPurchaseDate` (`procurement.purchase_order_date.record`) records for the lines of a draft or confirmed
order the day we ask for (`requested`) or the day the supplier promised (`promised`). Another day of the same kind
needs a reason, else it fails with `PurchaseDateReasonRequired`; naming the same day again records nothing. Every
day stays, with who recorded it; PostgreSQL refuses to change one.

Goods are expected on the last promised day, or as long as there is none on the last day we asked for. A confirmed
order is late when that day has passed and part of a line has not been received. What went back to the supplier is
not received again. `listDueArrivals` names the orders by day, and Situations tells who recorded it (`arrival_late`).
Why: [ADR-0221](../../../docs/decisions/0221-keep-the-promised-day-of-an-order-line.md).

### `PRC-DATE-2` A supplier is punctual when everything came by the first day

`arrivalPunctuality` (`procurement.purchase_order.read`) counts for one legal entity the order lines whose first expected
day fell in a period of at most a year, in all and per supplier, as `SAL-DATE-2` does for deliveries. The first day is the
first promise of the supplier, or without one the first day we asked for. What was never received counts as not kept.
The day of a receipt is the receipt date that was recorded with it, and on receipts from before it was kept the
day they were entered.
Why: [ADR-0224](../../../docs/decisions/0224-measure-punctuality-against-the-first-promise.md).

### `PRC-REST-1` Nobody waits for a closed rest

`closePurchaseRest` (`procurement.purchase_order.cancel`) records with a reason that what was never received of a
confirmed order is no longer waited for, for all lines or some. The ordered quantity stays. A closed unit is no
longer due (`PRC-DATE-1`), and receiving it fails with `PurchaseReceiptQuantityExceeded`, also in PostgreSQL. What
was received stays to be billed. Before the first receipt the order is cancelled as a whole
(`PurchaseNothingReceived`). A closing is never changed.
Why: [ADR-0222](../../../docs/decisions/0222-let-go-of-the-rest-of-an-order.md).

### `PRC-RCPT-1` Receiving is atomic with Inventory and idempotent

A confirmed order is received in one transaction with the Inventory movement; a retry returns the
recorded receipt, and an over-receipt cancellation is blocked.

### `PRC-DOC-1` Confirming a purchase order freezes its official document

Confirmation stores one versioned snapshot with a checksum, in its own transaction: number, currency,
the names, primary billing addresses, and identifiers of the issuer and the supplier, the supplier's
document language, the lines with the code and name of their product, and the totals. A failed
confirmation stores nothing, and a replay returns the order without writing another. Later changes to a
party, product, or tax rate do not reach it. A missing address does not stop the confirmation; the
snapshot records that there is none. It keeps every identifier with its scheme and the legal entity that
uses it.

Confirming therefore needs `party.read`, which is tenant-wide, besides the reads of `PRC-PO-5`.
PostgreSQL refuses a confirmation without a snapshot. An order confirmed before snapshots were kept has
none, and none is made for it. The memory store keeps no snapshot. The checksum does not depend on the
capture time, and an unconfirmed order has no official document.
Why: [ADR-0188](../../../docs/decisions/0188-record-purchase-order-facts-at-issuance.md).
Enforced by: `src/document.ts`, used by `src/postgres.ts`; the `purchase_order_mutation_trigger` trigger
and the `purchase_orders_issued_snapshot_check` constraint; `tests/document.test.ts`;
`tests/order-snapshot.postgres.test.ts`.

### `PRC-DOC-2` A purchase order prints as what it is

`POST /procurement/purchase-orders/:id/print` returns what an order prints; it makes no PDF. Its
`source` says what to mark on the page:

| Order                                             | `source`     | Facts                                                      |
| ------------------------------------------------- | ------------ | ---------------------------------------------------------- |
| Draft                                             | `draft`      | The current data, the tax estimated at the rates of today  |
| Confirmed                                         | `snapshot`   | The snapshot                                               |
| Cancelled                                         | `snapshot`   | The same snapshot; its `status` says that it is cancelled  |
| Confirmed or cancelled before snapshots were kept | `unofficial` | The current data; `notRecorded` names what the order lacks |

Only `snapshot` is official. Nothing is stored for a draft. Each unofficial copy is recorded with who
made it and what it lacked, in an append-only table, which is why the route is a POST. Such a copy states
its tax only if the order recorded it, and an order without a legal entity prints no issuer. An identifier that belongs to another legal
entity than the issuer is not printed.

Printing needs `procurement.purchase_order.read` for the order. A draft and an unofficial copy also need
`party.read` and `product.product.read`, and a draft `tax.tax_code.read`.
Why: [ADR-0188](../../../docs/decisions/0188-record-purchase-order-facts-at-issuance.md).
Enforced by: `src/print.ts`; the `purchase_order_unofficial_prints_mutation_trigger` trigger;
`tests/order-snapshot.postgres.test.ts`.

### `PRC-FORM-1` A purchase order prints in the form of the layout it was confirmed with

Procurement releases print layouts and form templates for `procurement.purchase_order` (ADR-0173,
ADR-0235). `procurement.print_layout.configure` saves layouts, and `procurement.document_template.design`
and `procurement.document_template.publish` gate the templates, as
[Billing does](../billing/RULES.md#bil-form-1-a-customer-invoice-can-print-in-a-form-the-tenant-designed).
A layout is the default, for one supplier language, or chosen when printing.

- Confirmation records the layout version that applies, and PostgreSQL keeps it. A later layout is for later
  orders. A draft and an unofficial copy use the layout that applies when they print.
- The form is marked over every page when it is not the official document: `DRAFT`, `CANCELLED`, or
  `UNOFFICIAL`, in the language of the form. A template cannot remove the mark.
- Without a layout, or with one that names no form, the print has the facts and no form.

Why: [ADR-0235](../../../docs/decisions/0235-design-documents-with-one-wasm-layout-engine.md).
Enforced by: `src/print.ts`, `src/postgres.ts`, `src/order-form.ts`; the
`procurement.protect_purchase_order_mutation` trigger function; `tests/order-snapshot.postgres.test.ts`.

### `PRC-READ-2` Purchase documents are read in their own legal entity

`procurement.purchase_order.read` and `procurement.supplier_price.read` can be given for one legal entity
([ADR-0187](../../../docs/decisions/0187-limit-role-grants-to-a-legal-entity.md)). A purchase order has
its own legal entity (`PRC-CUR-1`), its receipts and returns follow it, and a supplier account and its
prices follow the supplier's Party relationship. A record or a report of another entity is refused, and a
list or a search leaves its rows out. A record that stores no legal entity needs a tenant-wide grant; it is
never taken from the supplier. The supplier list and the matching of an order also read the Party
relationship, a shared record, so they need `party.party_relationship.read` for the whole tenant.
Enforced by: `reachingCommand` in `src/postgres.ts`, `src/documents.ts`, and `src/references.ts`;
`requireOrderEntity` in `src/store.ts`; `tests/chains/limited-order-reads.postgres.test.ts`;
`tests/chains/draft-legal-entity-migration.postgres.test.ts`.

### `PRC-LIST-1` Purchase orders and receipts are listed by page and by field

`PurchaseLists` lists the documents of one legal entity, the newest first, for `procurement.purchase_order.read`. A page
continues after its last document. Orders filter by supplier, status, the days they were made and confirmed, total, and
the product, quantity, and price of one line. Receipts filter by supplier, warehouse, the day the goods came in, and the
product and quantity of one line. A receipt keeps the legal entity of its orders, and its supplier is that of the orders
on its lines (`PRC-VRCPT-2`).
Why: [ADR-0288](../../../docs/decisions/0288-filter-every-list-from-fields-its-owner-declares.md).
Enforced by: `src/lists.ts`; `tests/chains/document-lists.postgres.test.ts`,
`tests/chains/limited-order-reads.postgres.test.ts`.

### `PRC-LIST-2` Returns to suppliers are listed by page and by field

`PurchaseLists.returns` lists the returns of one legal entity, the newest first, for `procurement.purchase_order.read`. They filter by
supplier, order, warehouse, day, and the product and quantity of one line. A return belongs to the legal entity of its order, or
to that of the supplier when the order was confirmed before it kept one.
Why: [ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `src/lists.ts`; `tests/chains/master-lists.postgres.test.ts`.

### `PRC-LIST-3` Whoever reads a list of Procurement keeps views of it

The views and columns of the three lists follow `BIL-LIST-4`. `procurement.list_view.configure` changes those of the company.
Why: [ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `src/list-views.ts`; `tests/chains/master-lists.postgres.test.ts`.

### `PRC-ENT-1` Purchase documents are changed in their own legal entity

The capabilities to add a supplier, set its prices, and draft, confirm, cancel, receive, and return a
purchase order can be given for one legal entity
([ADR-0187](../../../docs/decisions/0187-limit-role-grants-to-a-legal-entity.md)). The entity is the supplier's for a new order and a price, and the one stored on the order for the
rest; an order that stores none needs a tenant-wide grant. Receiving and returning goods also need the
stock capability in the warehouse's entity. An approver decides in the order's entity
(`PRC-REL-1`).
Enforced by: `reachingCommand` in `src/postgres.ts` and `src/documents.ts`, `requireOrderEntity` in
`src/store.ts`; `tests/chains/limited-order-commands.postgres.test.ts`.

### `PRC-PRICE-1` One supplier price per supplier account and product

`setSupplierPrice` (`procurement.supplier_price.configure`) replaces the price of a product for a
supplier account, together with the currency it is stated in; reading needs
`procurement.supplier_price.read`.

### `PRC-DRAFT-1` A document purchase order is priced and checked for approval when drafted

`draftPurchaseOrder` (`procurement.purchase_order.create`) accepts products of every type,
prices each line from an explicit price or the supplier price in the
order's currency (`SupplierPriceNotFound`, `PRC-CUR-1`), defaults the tax code through Tax for the purchase direction, and derives
the total. In the same transaction it submits an approval request when the policy requires one for
that total (strictly above the threshold) and returns it with the order.
Why: [ADR-0103](../../../docs/decisions/0103-adopt-threshold-approvals-with-separation-of-duties.md),
[ADR-0104](../../../docs/decisions/0104-adopt-valued-procure-to-pay-documents.md).

### `PRC-DRAFT-2` A purchase order can be sent twice and is made once

`draftPurchaseOrder` takes an id that the caller chose. The same person sending the same content under that id gets
the order that exists, with the tax of today and the approval request that counts now. Other content, another person,
or an order that was changed since fails with `PurchaseDocumentIdInUse`.
Why: [ADR-0293](../../../docs/decisions/0293-change-a-draft-by-the-revision-that-was-read.md).

### `PRC-DRAFT-3` A draft changes only from the revision that was read

`changePurchaseDraft` (`procurement.purchase_order.create`) replaces the lines of a draft, their order, and its
currency; the supplier stays. `getPurchaseDraft` gives the revision to name. When somebody changed the draft since,
the change fails with `PurchaseDraftChanged`; the same change sent again returns the draft. Recording the currency of
an older draft is a change too. Prices and tax codes are worked out as in `PRC-DRAFT-1`. A line that is named by its
id keeps the days recorded for it, and leaving such a line out fails with `PurchaseLineHasDates`.

A change withdraws a pending approval request, ends a decision, also when the total is the same, and asks again in
the same transaction when the policy requires it. Whoever changed the draft does not approve it.
Why: [ADR-0293](../../../docs/decisions/0293-change-a-draft-by-the-revision-that-was-read.md).
Enforced by: `src/drafts.ts`; `tests/chains/draft-changes.postgres.test.ts`.

### `PRC-APR-1` A draft order can be submitted for approval again after its request was withdrawn

`requestPurchaseApproval` (`procurement.purchase_order.create`) submits an approval request for the
order's total at that moment when the policy requires one, and returns the request that counts when
there is one already. An order that is not a draft fails with `PurchaseOrderInvalidState`. Withdrawing
is Approvals' own command, for the requester of a pending request; a withdrawn request never lets an
order be released.
Why: [ADR-0174](../../../docs/decisions/0174-narrow-approval-steps-with-resolvers.md) (decision 5).

### `PRC-REL-1` Releasing needs an approval granted for exactly the total, decided by someone else

When the policy requires approval for the order total, `releasePurchaseOrder`
(`procurement.purchase_order.confirm`) and the older `confirmPurchaseOrder` both refuse with
`PurchaseOrderApprovalRequired` unless an approved request exists whose amount **equals** the total.
Release first checks that the amount is at least the total, then confirms through
`confirmPurchaseOrder`, which requires equality, so an approval granted for more than the total is
also refused (with the request status `approved`). The refusal carries the request status, or
`missing` when no request exists; the older command also leaves a pending request for an approver.
The requester and who drafted or changed the order cannot decide the request (`SelfApprovalForbidden`, also enforced by the
database), and decisions are final. The request takes the order's legal entity, and its approvers must
hold the capability there or in the whole tenant
([ADR-0187](../../../docs/decisions/0187-limit-role-grants-to-a-legal-entity.md) decision 11).
Why: [ADR-0125](../../../docs/decisions/0125-require-an-approval-for-exactly-the-amount-it-releases.md)
(an approval is valid only for the amount it was requested for; it amends ADR-0103).
Enforced by: `src/order-lifecycle.ts` (`decideApprovalCover`, called by the release check in
`src/documents.ts` and by `pendingApproval` in `src/postgres.ts`);
`tests/approval-cover.postgres.test.ts` (below, equal, and above the total, on both paths); the
`approval_requests_separation_of_duties_check` constraint; the procure-to-pay chain test.

### `PRC-VRCPT-1` A valued receipt brings stock in at the purchase price against GRNI

`receiveValued` (`procurement.purchase_receipt.receive`) locks the confirmed order, rejects
quantities above what is still unreceived (`PurchaseReceiptQuantityExceeded`), numbers the receipt
`GR/` and keeps the number on the receipt (receipts before that have none), and receives the stock through Inventory at the order line's price against
`goods_received_not_invoiced`. A repeated receipt id returns the recorded receipt. An id of a receipt
of another order or warehouse is refused (`PurchaseDocumentIdInUse`).
Why: [ADR-0104](../../../docs/decisions/0104-adopt-valued-procure-to-pay-documents.md).

### `PRC-VRCPT-2` One receipt can cover several orders of one supplier

One truck can bring goods of several orders. `receiveOrders` records them as one receipt: one `GR/` number,
one warehouse, one stock movement, and lines that each name their order. The orders are of one supplier
account (`ReceiptOrdersOfOneSupplier`), and the rules of `PRC-VRCPT-1` hold for each of them: one line that
is too much refuses the whole receipt. The same product on two orders enters stock once, at the value of
both prices (`INV-VAL-4`). Each order shows the receipt with its own lines, and returns stay per order. A
repeated receipt id returns the recorded receipt when the warehouse and the set of orders are the same.
The receipt names an order in its header only when it has one, so whoever asks for its orders reads the lines.
Enforced by: `src/documents.ts`; the trigger `purchase_receipt_line_orders_trigger`;
`tests/chains/combined-receipts.postgres.test.ts`.
Why: [ADR-0281](../../../docs/decisions/0281-let-one-document-cover-several-orders.md).

### `PRC-COST-1` What is not kept in stock is a cost when it is received

A service, or a consumable, is ordered, approved, received, and billed like goods, but nothing enters
stock. Its receipt posts the purchase price to the account of the `operating_expense` role, or to the
account that a posting rule names for that product, against `goods_received_not_invoiced`. A return takes
it off again. One receipt can have both kinds; `stock` of the answer is null when it has no goods. The
receipt names a warehouse either way: the one that ordered.
Why: [ADR-0207](../../../docs/decisions/0207-buy-services-like-goods-without-stock.md).

### `PRC-RET-1` A return sends back at most what was received, at the purchase price

`returnToSupplier` (`procurement.purchase_return.create`) locks the order, rejects quantities above
received less already returned (`PurchaseReturnExceedsReceipt`), numbers the return `RET/`, and
issues the stock through Inventory at the order line's price against `goods_received_not_invoiced`,
not at moving average. A repeated return id returns the recorded return.
An id of a return of another order, warehouse, or date is refused (`PurchaseDocumentIdInUse`).
Why: [ADR-0104](../../../docs/decisions/0104-adopt-valued-procure-to-pay-documents.md).

Phase 5 outcome (2026-11-24): this rule stays on its PostgreSQL transaction (ADR-0124). Its staged
Alchemy model was removed on 2026-11-24; it is in git history at `f157dc5b`.

## Position

Procurement owns purchase intent and its business documents: Supplier Accounts, supplier prices,
purchase orders, receipts, and returns. It does not acquire authority merely because a document
contains references used by another domain.

```text
Party supplier relationship
        |
        v
Procurement SupplierAccount --(supplier price)--> PurchaseOrder: draft -> confirmed -> cancelled
                                                        |   (approval above threshold, PRC-REL-1)
                                                        v
                                     Receipt GR/... (stock in at PO price vs GRNI)
                                     Return RET/... (stock out at PO price vs GRNI)
                                                        |
                                                        v
                                     Billing supplier bill: three-way match (BIL-BILL-1)
```

Confirmation is not supplier acceptance or delivery, and cancellation is not supplier
acknowledgement or financial reversal. Two service surfaces exist: `ProcurementService`, the original
Supplier Account, purchase order, and unvalued receipt surface, and `PurchaseDocumentService`, which
carries the valued document flow above. Sourcing, requisitions, blanket agreements, multiple
currencies, supplier communication, and Process Studio publication are not supported.

## Authority Matrix

| Fact or responsibility                                             | Authority                              | Current rule                                                                       |
| ------------------------------------------------------------------ | -------------------------------------- | ---------------------------------------------------------------------------------- |
| Party identity, supplier role, Legal Entity, supplier relationship | Party                                  | Procurement consumes the public Party relationship contract                        |
| Tenant-local usable supplier identity                              | Procurement `SupplierAccount`          | References one active Party supplier relationship                                  |
| Supplier prices, purchase orders, receipts, returns                | Procurement                            | PostgreSQL-backed owner state                                                      |
| Approval policy, requests, and decisions                           | Approvals (framework)                  | Procurement asks and enforces the result (`PRC-REL-1`)                             |
| Tax code selection and rates                                       | Tax                                    | Procurement asks Tax for default codes; it computes no rate                        |
| Physical stock, valuation, and movement                            | Inventory                              | Receipts and returns move stock through the public Inventory contract              |
| Supplier bills, supplier credit notes, three-way match, payables   | Billing                                | Billing matches against Procurement's receipt and return quantities (`BIL-BILL-1`) |
| Payments to suppliers                                              | Settlement                             | Not a Procurement fact                                                             |
| Journals, accounts, periods                                        | Accounting                             | Reached through Inventory and Billing postings; Procurement posts none             |
| External supplier transmission and acknowledgement                 | Integrations plus Procurement contract | Not implemented                                                                    |

No package may mutate Procurement tables except Procurement. Procurement must not mutate Party,
Inventory, Billing, Accounting, Messaging, Process, or integration tables directly.

## Aggregate Model

### SupplierAccount

`SupplierAccount` is the Procurement-owned, tenant-local identity for a supplier relationship.

Required properties:

- opaque UUID identity;
- Tenant identity;
- one Party-owned supplier relationship;
- resolved Party and Legal Entity facts returned through the Party public contract;
- at most one Supplier Account for the same Tenant and supplier relationship.

A missing, foreign-Tenant, inactive, or non-supplier relationship is not eligible. Party remains the
authority for relationship kind and activity.

### PurchaseOrder

A Purchase Order contains:

- opaque UUID identity;
- Tenant identity;
- one tenant-local Supplier Account;
- the legal entity it is drafted for and its currency (`PRC-CUR-1`);
- status: `draft`, `confirmed`, or `cancelled`;
- zero confirmation metadata while draft;
- one immutable confirmation identity and `confirmedAt` after confirmation;
- at least one line;
- stable server-owned opaque UUID identity for each line;
- line snapshots containing opaque item UUID, positive PostgreSQL-bigint quantity, and exact
  non-negative two-decimal unit price;
- an exact owner-derived two-decimal total.

The public snapshot exposes stable line identity because future receipt evidence must reference an
immutable order line. Create input never accepts or controls that identity. Confirmation idempotency
metadata, private update timestamps, database constraint names, and driver failures remain private.

The current model has no unit-of-measure registry or conversion, discount, requested
delivery date, warehouse, receipt quantity, supplier document number, amendment version, or
replacement link. Those fields must not be inferred from generic ERP expectations.

## Purchase Order Lifecycle

```text
absent -> draft -> confirmed -> cancelled
```

All other transitions are invalid.

| Transition or query      | Preconditions                                                  | Effect                                                              | Capability                           | Retry behavior                                                                 | Public business failure                                                                                                                                           |
| ------------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `absent -> draft`        | Supplier Account exists in the Tenant; at least one valid line | Atomically persist header and lines; derive total                   | `procurement.purchase_order.create`  | No idempotency identity; a retry may create another draft                      | `SupplierAccountNotFound`, `DocumentCurrencyMismatch`, `AccountingLegalEntityNotFound`                                                                            |
| read                     | Order exists in the Tenant                                     | Return draft, confirmed, or cancelled snapshot                      | `procurement.purchase_order.read`    | Safe repeat                                                                    | `PurchaseOrderNotFound`                                                                                                                                           |
| `draft -> confirmed`     | Current state is draft                                         | Record confirmation identity and timestamp; freeze header and lines | `procurement.purchase_order.confirm` | Same key and order returns the original result; another key or order conflicts | `PurchaseOrderConfirmationIdempotencyConflict`, `PurchaseOrderInvalidState`, `PurchaseOrderNotFound`, `PurchaseOrderCurrencyRequired`, `DocumentCurrencyMismatch` |
| `confirmed -> cancelled` | Current state is confirmed                                     | Change only terminal status and private update timestamp            | `procurement.purchase_order.cancel`  | Natural idempotency: cancelled returns the existing result                     | `PurchaseOrderInvalidState`, `PurchaseOrderNotFound`                                                                                                              |

A draft has no committed effect and therefore is not cancelled. A mistaken confirmed order is
corrected by cancelling it and creating a new draft. Reopening or editing a confirmed/cancelled row
is forbidden because it would hide the prior commitment.

## Contract Invariants

### Status and metadata

```text
draft     => confirmation key is absent and confirmedAt is absent
confirmed => confirmation key is nonblank and confirmedAt is present
cancelled => original confirmation key is nonblank and confirmedAt is preserved
```

The public DTO mirrors the visible part of this invariant: drafts have `confirmedAt = null`, while
confirmed and cancelled orders have a valid timestamp.

### Exact quantity and money

- Quantity is a positive decimal integer string within PostgreSQL signed `BIGINT`.
- Unit price and total use the canonical exact financial major-amount boundary.
- Application arithmetic converts unit prices to integer minor units and uses `bigint`.
- Total is derived as `sum(quantity * unit price)`; callers never supply it.
- Floating-point arithmetic and implicit rounding are forbidden.

### Snapshot integrity

After confirmation, these facts cannot change:

- order and Tenant identity;
- Supplier Account;
- number, legal entity, and currency;
- confirmation identity and timestamp;
- line membership and line values;
- total and creation timestamp.

Cancellation preserves the same facts. Cancelled headers and lines are terminal and immutable.

### Tenant integrity

- All reads and writes include Tenant scope.
- Composite foreign keys prevent cross-Tenant Supplier Account and Purchase Order references.
- A foreign-Tenant order is reported as `PurchaseOrderNotFound`; existence is not disclosed.

## Transactions, Concurrency, and Idempotency

### Draft creation

Header and all lines commit in one `Database.transaction`. Any line or constraint failure rolls back
the header. The database foreign key is the final Supplier Account existence and Tenant-scope guard.

### Confirmation

Confirmation locks the header with `SELECT ... FOR UPDATE`, evaluates current state and idempotency,
and updates the row in one transaction. The Tenant-scoped unique confirmation identity prevents one
logical confirmation from naming multiple orders.

Line mutations lock the parent order in their trigger. This serializes confirmation with concurrent
line writes:

- if the line mutation locks first, confirmation observes its committed result;
- if confirmation locks first, the later line mutation observes a confirmed state and fails.

A lost confirmation response is resolved by retrying the same key or reading the order. A retry must
not invent a new key.

### Cancellation

Cancellation locks the header, checks the state, and performs `confirmed -> cancelled` in one
transaction. Concurrent cancellations serialize and converge on the same terminal result. No
cancellation idempotency key is stored because the current command has one terminal result and no
downstream side effect.

A future cancellation with external or cross-domain effects must revisit this rule before activation.

## PostgreSQL Enforcement

The Drizzle schema owns typed tables and supported constraints. Reviewed custom migrations own the
state and immutability triggers.

PostgreSQL enforces at least:

- every order starts as draft;
- only `draft -> confirmed -> cancelled` transitions are legal;
- status and confirmation metadata agree;
- a confirmation records a currency and a legal entity;
- confirmation identity is unique within a Tenant;
- confirmed and cancelled headers cannot be deleted or edited;
- confirmed and cancelled lines cannot be inserted, updated, moved, or deleted;
- confirmed and cancelled orders have at least one line;
- stored total exactly equals the line-derived total;
- line quantity is positive and unit price is non-negative;
- Supplier Account and order references remain tenant-local.

Known relational failures map to stable Procurement errors. Unknown database failures remain the
foundation-owned `DatabaseFailure`; raw SQL, SQLSTATE, driver objects, and constraint details never enter
the public DTO contract.

## Authorization

Procurement uses narrow business capabilities, one per business action; the authoritative list is
[`src/capabilities.ts`](./src/capabilities.ts). Approval decisions use the policy's approver
capability in the Approvals module.

Authorization occurs before protected reads or writes. Authentication does not grant Procurement
authority. The service denies by default and tests allow, deny, and Tenant-scope mismatch behavior.

The repository does not yet have a general production audit store or complete RLS policy path.
Confirmation and cancellation therefore must not be represented as providing complete actor audit
evidence beyond the current authorization decision and stored business state.

## Publication and Integration Boundary

The Procurement package publishes the bounded PUBLIC
`procurement.purchase_order.confirm` action and `procurement.purchase_order.confirmed` event. Version 2 of
the event adds the currency and the estimated tax total. Version 1 is no longer published, but stays in
the catalog because committed events may still be delivered.
Purchase Order creation and cancellation remain private. Confirmation appends the owner event
through the public Messaging contract inside the same transaction as the status change; an
idempotent replay returns the original order without appending a second event.

Do not add an event merely because a state changes. Publication requires:

- a named committed business fact;
- versioned payload and compatibility policy;
- correlation, causation, actor, and idempotency semantics;
- correction meaning;
- an approved consumer or Process Studio use case;
- atomic owner transaction plus Messaging contract invocation.

External supplier delivery additionally requires the integration architecture's timeout, retry,
unknown-outcome, provider-status, credential, and compensation rules.

## Goods Receipt Boundary

Goods Receipt is active as a bounded Level 2 Procurement capability through
`procurement.purchase_receipt.receive`. Procurement owns immutable receipt evidence and cumulative
allocation; Inventory owns physical movement and stock balance. Neither domain writes the other's
tables.

The selected contract is:

1. Only confirmed Purchase Orders are eligible. Draft and cancelled orders reject receipt work.
2. Purchase Order line identity is server-owned. The line's item identity must resolve to a tenant-local
   Inventory Item when the receipt creates physical stock.
3. One receipt uses one tenant-local Warehouse aligned with the Purchase Order Supplier Account's
   Legal Entity. Inventory validates the warehouse scope inside the shared PostgreSQL transaction.
4. Partial and repeated receipts are allowed. Cumulative quantity may not exceed the confirmed line
   quantity; over-receipt and duplicate line IDs are rejected.
5. Receipt quantities are positive whole-number quantities in the Inventory Item's immutable stock UOM.
6. The Tenant-scoped idempotency key returns the original receipt for the same input and rejects
   conflicting reuse.
7. Receipt locks the Purchase Order before checking status and cumulative quantities. Cancellation
   locks the same row and is rejected after any receipt evidence exists until a later return/reversal
   contract exists.
8. Procurement creates receipt evidence and invokes Inventory's public `receiveStock` contract in
   one PostgreSQL transaction. Inventory records the receipt ID as movement provenance.
9. A lost response is retried with the same idempotency key. No external unknown-outcome protocol is
   introduced because the bounded operation is PostgreSQL-local.
10. Purchase returns (`PRC-RET-1`) and valued receipts (`PRC-VRCPT-1`) exist; receipt reversal,
    external documents, and Process Studio publication remain separate gates.

The implementation and rationale are defined by
[`ADR-0047`](../../../docs/decisions/0047-define-procurement-goods-receipt-boundary.md). An Effect fiber, request
lifetime, or eventual event is not the durability mechanism for the synchronous stock invariant.

## Invoice Matching and Payables

Billing owns supplier bills, supplier credit notes, the three-way match, and payables
([ADR-0102](../../../docs/decisions/0102-split-billing-and-settlement.md),
[ADR-0104](../../../docs/decisions/0104-adopt-valued-procure-to-pay-documents.md)); its rules are
`BIL-BILL-1` to `BIL-BILL-3` and `BIL-CREDIT-1` in [`../billing/RULES.md`](../billing/RULES.md).
Procurement supplies the matching view (`getMatching`): per order line the ordered, received, and
returned quantities, price, and tax code. A purchase order total is not by itself a payable or
journal fact.

## Maturity

- `procurement.purchase_order.confirm` is a public typed action and
  `procurement.purchase_order.confirmed` a public owner event, catalog-tested with idempotent replay.
- Valued receipts, returns, supplier prices, and approval-gated release are covered end to end by
  the procure-to-pay chain test, and their refusals and replays by `tests/documents.postgres.test.ts`.
- Receipt reversal, external supplier documents, and Process Studio publication are not supported.

## Runtime Composition

`ProcurementLive` is composed in `erp/runtime` with Database, Authorization, Approvals, Accounting,
Party, Tax, Product, and Inventory dependencies. The module's routes are declared in [`http.ts`](./http.ts)
(ADR-0094). Keep handlers on the public package contract rather than importing persistence
internals.

## Implementation Map

| Concern                             | Owner path                                                   |
| ----------------------------------- | ------------------------------------------------------------ |
| Public schemas and service contract | `erp/modules/procurement/src/contract.ts`                    |
| Public tagged errors                | `erp/modules/procurement/src/errors.ts`                      |
| Service compatibility surface       | `erp/modules/procurement/src/service.ts`                     |
| Semantic persistence port           | `erp/modules/procurement/src/store.ts`                       |
| PostgreSQL implementation           | `erp/modules/procurement/src/postgres.ts`                    |
| Deterministic test implementation   | `erp/modules/procurement/src/memory.ts`                      |
| Named production/test layers        | `erp/modules/procurement/src/layers.ts`                      |
| Public package exports              | `erp/modules/procurement/mod.ts`                             |
| Capability constants                | `erp/modules/procurement/src/capabilities.ts`                |
| Closed authorization catalog        | `framework/modules/authorization/src/capabilities.ts`        |
| Drizzle schema                      | `db/schema/procurement.ts`                                   |
| Migration history                   | `db/migrations/`                                             |
| Contract tests                      | `erp/modules/procurement/tests/procurement.test.ts`          |
| PostgreSQL invariant tests          | `erp/modules/procurement/tests/procurement.postgres.test.ts` |

Persistence tables, repositories, Drizzle query types, confirmation keys, and migration helpers are
private and must not be re-exported.

## Evolution and Decision Records

This document is the canonical current-state Procurement specification. Routine owner-local contract
work updates this file directly together with code, schema, and tests.

Create a new ADR only when Procurement work makes a difficult-to-reverse decision such as:

- moving authority between domains;
- selecting a cross-domain atomicity or consistency protocol;
- activating an external provider or strategic dependency;
- changing financial or stock authority;
- publishing a compatibility-sensitive action or event contract;
- introducing document versioning that supersedes the current immutable-snapshot model.

Do not create one ADR per command, field, status, or migration when the change follows this existing
architecture. Historical ADRs explain why the baseline was selected; this specification owns the
complete current behavior.
