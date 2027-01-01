# Sales Rules

> **Status:** Current rules owned by the Sales module (ADR-0123), moved here from
> `docs/architecture/sales.md`. This file wins over ADR text for what the module does now.
>
> **Owns:** Sales customer, quotation, and sales-order authority; exact order totals; order
> lifecycle and confirmation idempotency; Sales authorization capabilities; and the boundary to
> Inventory, Accounting, Messaging, Process, and the frontend.
>
> **Related documents**
>
> - Canonical architecture: [`docs/architecture/architecture-spec-v4.md`](../../../docs/architecture/architecture-spec-v4.md)
> - State and consistency: [`docs/architecture/state-and-consistency.md`](../../../docs/architecture/state-and-consistency.md)
> - Authorization: [`docs/architecture/authorization.md`](../../../docs/architecture/authorization.md)
> - Financial ledger: [`docs/architecture/financial-ledger.md`](../../../docs/architecture/financial-ledger.md)
> - Integration architecture: [`docs/architecture/integration-architecture.md`](../../../docs/architecture/integration-architecture.md)
> - Process Studio: [`docs/architecture/process-studio.md`](../../../docs/architecture/process-studio.md)
> - Order lifecycle decision:
>   [`docs/decisions/0033-extend-order-lifecycle-and-gate-pgque.md`](../../../docs/decisions/0033-extend-order-lifecycle-and-gate-pgque.md)
> - Exact amount boundary:
>   [`docs/decisions/0042-exact-financial-amount-boundary.md`](../../../docs/decisions/0042-exact-financial-amount-boundary.md)
> - Owner-local business surfaces:
>   [`docs/decisions/0046-adopt-owner-local-business-surface-and-generated-ergonomics.md`](../../../docs/decisions/0046-adopt-owner-local-business-surface-and-generated-ergonomics.md)

## Identified rules

Each rule has an identifier that the test enforcing it names as `[ID]`, in a comment above the test
or in its title; `tests/architecture/modules.test.ts` fails when a rule has no such test or a test
names an unknown rule. The sections after the rules describe the module around them.

### `SAL-ORDER-1` Orders move only draft, confirmed, cancelled

A confirmed or cancelled order keeps its confirmation metadata, and its header and lines are
immutable except for the cancellation status change; no transition reopens a terminal order.
PostgreSQL rejects orphaned confirmation metadata and changes to confirmed snapshots and totals.
Proved by: `tests/order-lifecycle.proof.ts` ([ADR-0291](../../../docs/decisions/0291-prove-the-pure-money-and-stock-decisions.md)).

### `SAL-ORDER-2` Confirmation is idempotent and publishes one event

Confirming with the same idempotency key returns the recorded result and one
`SalesOrderConfirmedEvent`; a different key after confirmation fails with
`SalesOrderConfirmationIdempotencyConflict`, and so does a key another order in the tenant already
used. The event is appended in the confirmation transaction, so a failed append rolls the
confirmation back. The key returns the recorded result only while the order is still confirmed: a
retry after cancellation fails with `SalesOrderInvalidState` (`cancelled`), and a client that lost
the first response reads the order to learn it was confirmed and then cancelled.
Proved by: `tests/order-lifecycle.proof.ts` ([ADR-0291](../../../docs/decisions/0291-prove-the-pure-money-and-stock-decisions.md)).

### `SAL-ORDER-4` An order without a quotation is confirmed only with the approval its policy asks for

An order drafted without a converted quotation states three things to its approval policy (`sales.order`): its
total, `discount_percent`, and `price_basis`. The discount is the highest one of its lines against the customer's
price list on the day of the draft, as a quotation would have named it. `price_basis` is `unlisted` when a line
has no list price in the currency of the order, since its discount is then unknown and not zero. Both are
stored when the lines are written, so a new price list does not change what was approved, and a change of the
draft reads them again and ends the approval (`SAL-DRAFT-2`).

The total is stated in the currency of the order and compared with the limits at today's rate; without a rate, asking and
confirming fail with `ApprovalRateMissing`
([ADR-0302](../../../docs/decisions/0302-set-approval-levels-inside-the-approval-step.md)). A quotation (`SAL-QUOT-4`) and a
return (`SAL-RET-2`) do the same. When a step covers them, `confirmOrder` fails with `SalesOrderApprovalRequired` until an approved request stands
for exactly these facts. Confirming only reads the request; `requestOrderApproval` (`sales.order.create`) makes it.
Nobody who drafted, changed, or asked for the order approves it. An order from a converted quotation has
`price_basis` `quotation` and asks for nothing more (`SAL-QUOT-4`). Naming a quotation in an order with its own
lines is not a conversion. Without a policy nothing is asked. The credit limit is a separate check
(`SAL-CREDIT-1`). The confirmation uses the approval, which its approver could take back until then
([ADR-0276](../../../docs/decisions/0276-let-an-approver-take-back-a-decision-until-it-is-used.md)); sending a quotation (`SAL-QUOT-4`) and accepting a return (`SAL-RET-2`) do the same.
Why: [ADR-0214](../../../docs/decisions/0214-review-the-discount-of-an-order-without-a-quotation.md).
Enforced by: `src/order-approval.ts`; `tests/quotation-approval.postgres.test.ts`.

### `SAL-ORDER-3` Order references stay within one tenant and one customer

Customer, quotation, order, and line references are tenant-local through composite constraints, and
an order cannot reference a quotation of another customer. Line quantities are positive integers
within PostgreSQL `BIGINT`.

### `SAL-CUST-1` A customer email is canonical and unique in its tenant

Emails are trimmed and lowercased; PostgreSQL rejects other values and duplicates in a tenant.

### `SAL-AUTH-1` Sales capabilities are denied by default

Reads, confirmation, cancellation, and confirmed-order totals each need their capability in the
tenant.

### `SAL-READ-1` Customers and documents are read in their own legal entity

`sales.customer.read`, `sales.quotation.read`, and `sales.order.read` can be given for one legal entity
([ADR-0187](../../../docs/decisions/0187-limit-role-grants-to-a-legal-entity.md)). A quotation and an
order keep the legal entity of their customer from the first draft, and PostgreSQL refuses to change an
order's after confirmation. A customer, a document, or a report of another entity is refused, and a list
or a search leaves its rows out. A delivery belongs to the entity it was recorded in.

A record without a legal entity needs a tenant-wide grant: a customer without a Party role, its
documents, and an order confirmed before it stored one. Such an order counts in its customer's legal
entity only for a person who may read the whole tenant. Customer groups, price lists, and custom fields
are read with a tenant-wide grant.
Enforced by: `reachingCommand` in `src/service.ts`, `src/documents.ts`, `src/pipeline.ts`,
`src/references.ts`, and `src/customer-groups.ts`; the `sales_terminal_order_mutation_trigger` trigger;
`tests/chains/limited-order-reads.postgres.test.ts`;
`tests/chains/draft-legal-entity-migration.postgres.test.ts`.

### `SAL-LIST-1` Orders, quotations, and deliveries are listed by page and by field

`SalesLists` lists the documents of one legal entity, the newest first: orders and deliveries for `sales.order.read`,
quotations for `sales.quotation.read`. A page continues after its last document, also when two have the same moment.
The fields are the customer, the status, the days it was made and confirmed or is valid until, the total, and the
product, quantity, and price of one line; a delivery has its warehouse and day instead. A day is the one of the legal
entity. A total is compared only in the currency of the legal entity, so an order in another currency never matches it.
The customer of a delivery is that of the orders on its lines (`SAL-DLV-3`). A document of a customer without a legal
entity is in no such list; `listOrders` and `listQuotations` still have it.
Why: [ADR-0288](../../../docs/decisions/0288-filter-every-list-from-fields-its-owner-declares.md).
Enforced by: `src/lists.ts`; `tests/chains/document-lists.postgres.test.ts`,
`tests/chains/limited-order-reads.postgres.test.ts`.

### `SAL-LIST-2` Customers are listed by name, with what they owe

`SalesLists.customers` lists the customers of one legal entity by name for `sales.customer.read`. They filter by group, price
list, credit limit, the day they were made, the company's own fields, and what they owe (`BIL-LIST-7`). A customer without a
legal entity is in no such list; `listCustomers` still has it.
Why: [ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `src/lists.ts`; `tests/chains/master-lists.postgres.test.ts`.

### `SAL-LIST-3` Returns from customers are listed by page and by field

`SalesLists.returns` lists the returns of one legal entity, the newest first, for `sales.order.read`. They filter by customer, order,
status, where they came from, the days they were asked and accepted, and the product and quantity of one line.
Why: [ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `src/lists.ts`; `tests/chains/master-lists.postgres.test.ts`.

### `SAL-LIST-4` Whoever reads a list of Sales keeps views of it

The views and columns of the five lists follow `BIL-LIST-4`. `sales.list_view.configure` changes those of the company.
Why: [ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `src/list-views.ts`; `tests/chains/master-lists.postgres.test.ts`.

### `SAL-ENT-1` A customer and a document are changed in their own legal entity

The capabilities to create a customer, set a credit limit, quote, order, confirm, cancel, and deliver can
be given for one legal entity
([ADR-0187](../../../docs/decisions/0187-limit-role-grants-to-a-legal-entity.md)). The entity is the one stored on the customer, quotation, order, or delivery; a new document takes
its customer's. It is checked before anything else is answered: before the credit limit, whose refusal
names a balance, and again on a recorded delivery whose id the caller chose. Expiring quotations expires
those of the entities the person decides in. An order is confirmed only for its own entity, also by
someone who may act in both, so its stock and revenue cannot land in another one. A record without a legal entity needs a tenant-wide grant,
and so do price lists, customer groups, and custom fields, which the tenant shares.
Enforced by: `reachingCommand` in `src/service.ts` and `src/documents.ts`;
`tests/chains/limited-order-commands.postgres.test.ts`.

### `SAL-CREDIT-1` A draft order past the customer's credit limit is not confirmed

A customer's credit limit is a non-negative amount (null means no limit) set by `setCreditLimit`
behind `sales.credit_limit.configure`. Confirming a draft order fails with `CreditLimitExceeded`,
before the order changes, when the customer's open receivables plus their confirmed orders not yet
invoiced (never below zero) plus the order total exceed the limit. The limit is in the base currency of
the customer's legal entity, and orders in another currency count at their value with today's rate; without
a rate the check fails with `CreditRateMissing`. Billing answers the receivables, the invoiced amounts, and
those values through the `CreditExposure` port. A retried confirmation of a confirmed order
is not checked again, delivery and invoicing are not gated, and a customer without a party role and
legal entity is never gated.
Why: [ADR-0108](../../../docs/decisions/0108-gate-order-confirmation-on-customer-credit-limit.md).
Enforced by: `src/credit.ts`; `tests/chains/order-to-cash.postgres.test.ts`, `tests/chains/approval-currency.postgres.test.ts`.

Phase 5 outcome (2026-11-24): this rule stays on its PostgreSQL transaction (ADR-0124). Its staged
Alchemy model was removed on 2026-11-24; it is in git history at `f157dc5b`.

### `SAL-CREDIT-2` Credit checks for one customer run one at a time

Confirmation locks the customer row before it reads the exposure, so of two orders that each fit the
limit but not together, only one is confirmed.

Phase 5 outcome (2026-11-24): this rule stays on its PostgreSQL transaction (ADR-0124). Its staged
Alchemy model was removed on 2026-11-24; it is in git history at `f157dc5b`.

### `SAL-CUST-2` A document customer is a Party customer role with a legal entity

`createPartyCustomer` (`sales.customer.create`, `POST /sales/party-customers`) accepts only an
active Party relationship of kind `customer`, otherwise `CustomerPartyRoleInvalid`; it takes the
name, party, relationship, and legal entity from Party and returns the existing customer for a
relationship that already has one. A legacy customer without a party role and legal entity cannot be
quoted, priced, delivered to, or have an order confirmed (`CustomerLegalEntityRequired`;
`SAL-NUM-1`).
Why: [ADR-0099](../../../docs/decisions/0099-make-sales-customers-party-roles.md).

### `SAL-GROUP-1` A customer is in at most one group

A customer group is the tenant's own name for a set of customers, such as retail or government. Names
are unique in the tenant, whatever their case. `sales.customer_group.configure` creates and renames
groups and puts a customer in one or in none; `sales.customer.read` reads them. A group carries no
price, limit, or permission. Print layouts read it when an invoice is issued (`BIL-PRINT-1`). A group
is not removed: take its customers out, or rename it.
Why: [ADR-0186](../../../docs/decisions/0186-keep-customer-groups-in-sales-and-document-preferences-in-party.md).

### `SAL-PRICE-1` Prices come from tenant price lists

Price lists are unique by name in a tenant (`PriceListAlreadyExists`). A price starts on a date. A
regular price applies until a later regular one starts; a temporary price has a last day and wins
over the regular one through that day. A price row without an amount means the product has no price in
that time. `setPrice` starts a regular price on the tenant's current date or a later one
(`PriceDatePassed` for an earlier one). With the price the caller saw, null for none, it refuses to replace
another one (`PriceChanged`); the price import uses that, so it never replaces a price. Prices from before dated prices start on 1970-01-01. Creating,
pricing, assigning a list to a customer, and taking the customer off it need
`sales.price_list.configure`.
Why: [ADR-0181](../../../docs/decisions/0181-date-the-prices-of-a-price-list.md).

### `SAL-PRICE-2` Many prices are saved together or not at all

`savePrices` (`sales.price_list.configure`) starts up to 1,000 prices, on one or more lists, on the
tenant's current date or a later one. A null price removes the price. Each entry carries the price the
caller saw for the start date; if another one applies there now, nothing is saved and `PriceChanged`
names the products. An entry that already has the new price is not a conflict, so a save can be
repeated. Over HTTP the error has only its code, and the caller reads the prices again.

With a last day the price is temporary, and the regular price of the day applies again after it. The
period must not end before it starts (`PricePeriodInvalid`). Every new price, regular or temporary,
ends a temporary price that still runs on its start date and replaces the temporary prices that start
within its period, so they never overlap; the database refuses an overlap too. Regular prices that
start during a temporary one are kept.
Why: [ADR-0181](../../../docs/decisions/0181-date-the-prices-of-a-price-list.md).

### `SAL-PRICE-3` Only prices that have not started can be cancelled

`cancelScheduledPrices` (`sales.price_list.configure`) removes the prices of the given products that
start after the tenant's current date. Today's price stays. A temporary price that already runs keeps
its last day.

### `SAL-QUOT-1` A quotation is priced from the list price or the customer's price list

`draftQuotation` (`sales.quotation.create`) prices each line from an explicit list price or the
price in effect on the customer's price list on the tenant's current date (`ProductPriceNotFound`
when neither exists), applies the discount percent (at most two decimals) rounded half up to the
cent, defaults the tax code through Tax for the sales direction, and derives the total from the
lines. The caller cannot choose the date, and later price changes do not change the quotation until its draft
is changed (`SAL-DRAFT-2`).

Pricing records the price-list currency or the currency declared for manual pricing. It rejects a
conflicting declaration. A converted order preserves the quotation currency. Direct orders for
Party customers need a declared currency if their linked quotation does not supply one.

### `SAL-TERM-1` Order confirmation freezes receivable terms

Confirmation copies the Settlement assignment's identity, name and net days into the order in
the confirmation transaction. With no assignment it records zero days, which means payment is due
on issuance. Historical orders retain their original facts.
See [ADR-0154](../../../docs/decisions/0154-capture-invoice-facts-at-issuance.md).

### `SAL-QUOT-2` Quotations move draft, sent, then accepted or rejected, or expire

Sending needs `sales.quotation.send`; accepting, rejecting, and expiring need
`sales.quotation.decide`. Repeating the current target state returns the quotation unchanged; any
other starting state fails with `QuotationInvalidState`. A sent quotation can be accepted through its
`validUntil` date in the tenant's time zone; after it, also before it is marked expired, accepting
fails with `QuotationLapsed`, and a new quotation is needed. `expireQuotations` marks sent quotations
whose `validUntil` is before the given date as expired and leaves drafts and decided quotations
alone. `POST /sales/quotation-documents/expire` gives today's date in the tenant's time zone; the
caller cannot choose one. The `situations-worker` process does the same at every interval, as its
service account.

### `SAL-QUOT-3` Only an accepted quotation converts, once

`convertQuotation` (`sales.order.create`) copies an accepted quotation's lines and terms into a draft
order under a lock on the quotation; converting again returns the same order, and any other state
fails with `QuotationInvalidState`.

### `SAL-QUOT-4` A quotation is sent only with the approval its policy asks for

A quotation states two things to its approval policy (`sales.quotation`): its total and
`discount_percent`, the highest discount of its lines. When a step covers them, `sendQuotation` fails with
`QuotationApprovalRequired` until an approved request stands for exactly that total and that discount. The
first refusal submits the request, and the refusal carries its status. The check comes before sending,
because that is when the price is promised; an accepted quotation gives its order the same lines
(`SAL-QUOT-3`). A rejected one stays unsent until its draft is changed, which ends the decision
(`SAL-DRAFT-2`). Who drafted or changed it approves it no more than who sends it. Without a policy nothing is asked.
Why: [ADR-0195](../../../docs/decisions/0195-match-approval-steps-on-released-measures.md),
[ADR-0200](../../../docs/decisions/0200-keep-each-sales-obligation-as-its-own-fact.md) (decision 5).

### `SAL-DRAFT-1` An order or a quotation can be sent twice and is made once

`createOrder` and `draftQuotation` take an id that the caller chose. The same person sending the same content under
that id gets the document that exists, also when both arrive at the same time and when it was confirmed or sent since.
Other content, another person, or a document that was changed since fails with `SalesDocumentIdInUse`. Without an id
every call makes a new document.
Why: [ADR-0293](../../../docs/decisions/0293-change-a-draft-by-the-revision-that-was-read.md).

### `SAL-DRAFT-2` A draft changes only from the revision that was read

`changeOrderDraft` (`sales.order.create`) and `changeQuotationDraft` (`sales.quotation.create`) replace the lines of a
draft, and the last valid day of a quotation. `getOrderDraft` and `getQuotationDraft` give the revision to name. When
somebody changed the draft since, the change fails with `SalesDraftChanged` and nothing is written. The same change
sent again returns the draft.

The customer and the currency stay. Prices, tax codes, discounts, and the total are worked out again as on a new
document. A product that is no longer used may stay on the draft, and a new line cannot take one (`ProductInactive`).
An order line that is named by its id keeps the days recorded for it; leaving such a line out fails with
`OrderLineHasDates`. An order from a converted quotation keeps the lines the customer accepted
(`OrderFollowsQuotation`).

A change withdraws a pending approval request, and a decision about the draft stops counting, also when the total is
the same. Whoever changed the draft does not approve it. Confirming and changing an order lock its customer first, so
one waits for the other. Sending a quotation that changed while it was checked fails with `SalesDraftChanged`.
Why: [ADR-0293](../../../docs/decisions/0293-change-a-draft-by-the-revision-that-was-read.md).
Enforced by: `src/drafts.ts`; `tests/chains/draft-changes.postgres.test.ts`.

### `SAL-DLV-1` Deliveries never exceed the confirmed order

`recordDelivery` (`sales.delivery.record`) locks the order, requires it to be confirmed
(`SalesOrderInvalidState`), rejects unknown lines (`OrderLineNotFound`) and quantities beyond what is
still undelivered or has to be replaced (`DeliveryExceedsOrder`), numbers the delivery `DO/` per legal entity, and returns
the recorded delivery for a repeated delivery id. An id of a delivery of another order, warehouse, or
date is refused (`DeliveryIdInUse`). Two simultaneous deliveries of the same remainder
cannot both succeed. Sales records the delivery only; it writes no stock or ledger entry.
Why: [ADR-0101](../../../docs/decisions/0101-coordinate-sales-delivery-with-inventory.md).

### `SAL-DLV-2` A delivery issues stockable products in the same transaction

Process's `OrderToCashService.deliverOrder` records the Sales delivery and, in the same transaction,
issues each stockable product through Inventory at moving average against `cost_of_goods_sold`, with
the delivery as source; service products move no stock. A failed issue rolls the delivery back, and a
retried delivery id returns the recorded result.
Why: [ADR-0101](../../../docs/decisions/0101-coordinate-sales-delivery-with-inventory.md),
[ADR-0100](../../../docs/decisions/0100-adopt-moving-average-inventory-valuation.md).

Phase 5 outcome (2026-11-24): this rule stays on its PostgreSQL transaction (ADR-0124). Its pilot
model and story were removed on 2026-11-24; they are in git history at `821d88ce`.

### `SAL-DLV-3` One delivery can cover several orders of one customer

`recordOrdersDelivery`, which Process runs as `OrderToCashService.deliverOrders`, records goods of several orders
as one delivery: one `DO/` number, one warehouse, one stock issue, and lines that each name their order. The
orders are of one customer in one legal entity (`DeliveryOrdersOfOneCustomer`), and `SAL-DLV-1`, the advance
(`SAL-ADV-1`), and `SAL-DLV-2` hold for each of them: what stops one line stops the whole delivery. A product
that two orders ask for leaves stock once (`INV-VAL-4`). Each order shows the delivery with its own lines. The
delivery names an order in its header only when it has one, so whoever asks for its orders reads the lines.
Enforced by: `src/documents.ts`; the trigger `sales_delivery_line_orders_trigger`;
`tests/chains/combined-deliveries.postgres.test.ts`.
Why: [ADR-0281](../../../docs/decisions/0281-let-one-document-cover-several-orders.md).

### `SAL-OBL-1` What a line owes is a sum of its documents

Per order line, Sales adds up what was delivered, proven, delivered again, and given up, from the
deliveries, their proofs, and the returns. None of these figures is stored, and no document changes
another one's. `chargeable` is what may be invoiced. An order on the basis `delivery` charges what was
delivered, less the units that are replaced or credited. On the basis `proof` it charges what the proofs
say was received, less what the customer sent back. A unit that is replaced is owed again beside the
ordered quantity, so a delivery may carry it. The credit check leaves out what the customer does not pay for.

The basis is a term of the customer (`setInvoicingTerms`, `sales.invoicing_term.configure`), copied into an
order when it is confirmed. The cadence, set with it, says whether Billing proposes one invoice for all
deliveries of the customer (`BIL-MONTH-1`); it is not copied, so a change applies to what is not invoiced yet.
Why: [ADR-0200](../../../docs/decisions/0200-keep-each-sales-obligation-as-its-own-fact.md).

### `SAL-OBL-2` A customer's obligations are those of every confirmed order

`listCustomerObligations` (`sales.order.read`) names each confirmed order of a customer of one legal entity with, per
line, the units to deliver and until when, delivered units that wait for a proof on the basis `proof`, units missing in a proof without a
decision, and what is `chargeable` (`SAL-OBL-1`). With them come the advances that were asked and not withdrawn, and
the returns that wait. A customer of another legal entity is not found. Documents joins it with what Billing invoiced and
what Settlement holds (`GET /documents/customers/:id/position`).
Why: [ADR-0228](../../../docs/decisions/0228-show-where-a-customer-stands.md).

### `SAL-POD-1` A delivery has one proof, which never changes it

`recordDeliveryProof` (`sales.delivery_proof.record`, limited like a delivery) records the day, who received
the goods, where the evidence is, and each line of which less was received, with a reason. It is refused before the delivery date, for more
than was delivered, and for less than the customer already returned (`DeliveryProofInvalid`). The same proof
again returns the recorded one; another one is refused (`DeliveryProofConflict`). PostgreSQL refuses every
change. The proof covers every order of the delivery (`SAL-DLV-3`), and an order shows its own lines of it. A mistake in it is corrected by a return: units found later are a difference with the outcome `none`.

### `SAL-RET-1` A return decides about units nobody else decided about

`requestReturn` (`sales.customer_return.request`) numbers a return `RET/` per legal entity for one delivery.
Its origin is a difference in the proof or a request of the customer. Each line says apart from each other
whether the goods come back and whether the customer gets a credit, other units, or nothing. A difference
covers at most what the proof misses and nobody has decided; a customer returns at most what they received
and have not asked to return (`ReturnExceedsDelivery`). A return is of one order, because its credit, its
replacement, and its approval are; lines of two orders of one delivery are refused (`ReturnOfOneOrder`). A difference, and every return of an order invoiced
on proof, needs the proof first (`DeliveryNotProven`).

A line whose goods come back settles as they arrive (`SAL-RET-3`); any other settles when the return is
accepted. `closeReturn` stops waiting for the rest, which the customer can then ask to return again.
`listReturnableDeliveries` (`sales.order.read`) gives the twenty newest deliveries to a customer, or those whose
number holds a text, with what of each line can still be returned.
`listOpenReturnWork` lists the differences without a decision and the returns that wait for one or for goods.
Situations reads the same list: a difference needs somebody at once, and a return once it waits too long
(ADR-0211).

### `SAL-RET-2` A return is accepted with the approval its policy asks for

A return states its credit at the order's prices, before tax, and whether it credits goods that stay behind
(`credit_without_goods`) to the policy `sales.customer_return`. When no step covers them it is accepted at
once. Otherwise it waits as `requested`, and `acceptReturn` fails with `ReturnApprovalRequired` until an
approval stands for exactly that. Nothing is received, credited, or delivered again before. A return says
the same from its request on, so another one needs its own approval; `cancelReturn` withdraws a request.

### `SAL-RET-3` Returned goods come back through inspection

Process's `OrderToCashService.receiveReturn` records the receipt in Sales (`sales.customer_return.receive`)
and takes stockable products into Inventory in one transaction, never more than the return still expects.
The stock waits in `inspection` at the cost of its delivery (`INV-RET-1`). A repeated receipt id returns the
recorded receipt.

### `SAL-ADV-1` An order can wait for an advance before it is delivered

`requestAdvance` (`sales.order_advance.request`) asks for an amount of a confirmed order by a day; an order
can have several, and `cancelAdvanceRequest` stops asking. A request posts nothing. While the requests that
hold the delivery ask for more than has come in for the order, `recordDelivery` fails with
`AdvanceOutstanding`. What came in, less what was given back, is Settlement's answer through the port
`OrderAdvancesReceived` (`SET-ADV-1`).
Why: [ADR-0200](../../../docs/decisions/0200-keep-each-sales-obligation-as-its-own-fact.md).

### `SAL-DATE-1` A promised day is kept beside the day that was asked for

`recordOrderDate` (`sales.order_date.record`) records for the lines of a draft or confirmed order the day the
customer asked for (`requested`) or the day that was promised (`promised`). One never changes the other. Another
day of the same kind needs a reason, else it fails with `OrderDateReasonRequired`; naming the same day again
records nothing. Every day stays, with who recorded it; PostgreSQL refuses to change one.

A confirmed order is late when the latest promised day of a line has passed and part of the line is still to be
delivered, which includes units that are delivered again (`SAL-OBL-1`). A line without a promised day is never
late. `listDueDeliveries` names them by day, and Situations tells who promised the day (`delivery_late`).
Why: [ADR-0221](../../../docs/decisions/0221-keep-the-promised-day-of-an-order-line.md).

### `SAL-DATE-2` Punctual means complete by the first day that was promised

`deliveryPunctuality` (`sales.order.read`) counts for one legal entity the order lines whose first promised day fell
in a period of at most a year, in all and per customer: how many were complete by that first day, by the last
promised day, and by the day the customer asked for, and how many are incomplete to this day. A line is complete by a
day when what was still owed on it had been delivered by then: units let go of by that day are not owed, and units let go of
later were. A day that is not over is not counted. Lines of orders that were cancelled after confirmation are counted
apart, because nobody recorded on whose account that was.
Why: [ADR-0224](../../../docs/decisions/0224-measure-punctuality-against-the-first-promise.md).

### `SAL-REST-1` The rest of a delivered order is let go, not cancelled

`closeOrderRest` (`sales.order.cancel`) records with a reason that what was never delivered of a confirmed order
will not be, for all lines or some. The ordered quantity stays. A closed unit is no longer due (`SAL-DATE-1`), cannot
be delivered (`DeliveryExceedsOrder`), and no longer uses the customer's credit limit (`SAL-CREDIT-1`). What was
delivered, invoiced, or has to be delivered again is untouched: deliveries fill the order first. Closing a line
without a rest records nothing, and a closing is never changed; PostgreSQL refuses it.

Before the first delivery the order is cancelled as a whole (`OrderNothingDelivered`), and after it no longer:
`cancelOrder` fails with `SalesOrderHasDeliveries`, also in PostgreSQL. Otherwise what was delivered could not be
invoiced any more.
Why: [ADR-0222](../../../docs/decisions/0222-let-go-of-the-rest-of-an-order.md).

### `SAL-LINE-1` A line can say what it is for

A line of a quotation or an order can carry a description of at most 200 characters beside its product. The order
takes it from its quotation, and no command changes it afterwards. Billing writes it behind the product on every
invoice of the line. Work that is charged in stages is a line per stage, with its own price, promised day
(`SAL-DATE-1`), delivery, and proof; on the basis `proof` a stage is charged once the customer accepted it
(`SAL-OBL-1`). Enforced by: `tests/chains/order-stages.postgres.test.ts`.
Why: [ADR-0231](../../../docs/decisions/0231-say-what-an-order-line-is-for.md).

### `SAL-NUM-1` A quotation is numbered when sent, an order when confirmed

`sendQuotation` gives the quotation `QT/<fiscal year>/<value>` and `confirmOrder` gives the order
`SO/<fiscal year>/<value>` from the gapless series of the document's legal entity (ADR-0095), in the
transaction that changes the status: a rollback returns the value, and repeating the command returns
the number already issued. A draft has none (PostgreSQL rejects a draft with a number), a number never
changes once issued, and a new fiscal year restarts at 1. The legal entity of an order is its own, else
its customer's, which the confirmation then records; an order whose customer has no legal entity (a legacy customer, `SAL-CUST-2`) is not
confirmed: `confirmOrder` fails with `CustomerLegalEntityRequired` and leaves it a draft, so a
confirmed order always has a number (an order confirmed before this rule may still have none). The
date of the number is the UTC date of the confirmation or sending.

## Position

Sales owns customers in their Sales role, price lists, quotations, sales orders, and delivery
evidence. It owns the meaning of order lines, derived totals, the quotation and order lifecycles, and
how much of an order has been delivered. The browser is a projection and command client; it does not
calculate authoritative totals, decide lifecycle eligibility, move stock, post journals, or bypass
authorization.

```text
Party customer relationship
   |
   v
Customer --(price list)--> Quotation: draft -> sent -> accepted | rejected | expired
                                   |
                                   v (convert accepted)
                             SalesOrder: draft -> confirmed -> cancelled
                                   |
                                   v (record delivery; Process issues stock)
                             Delivery DO/...  --> Billing invoices delivered quantity
```

Two service surfaces exist. `SalesService` is the original owner-local customer, quotation, and
order surface (create, confirm, cancel). `SalesDocumentService` carries the document flow above:
Party customers, price lists, quotation lifecycle and conversion, credit limits, deliveries, and
fulfillment.

## Authority matrix

| Fact or responsibility                                          | Authority                           | Current rule                                                                        |
| --------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------- |
| Tenant and authenticated principal                              | Identity / API composition          | Every service input includes tenant and principal context                           |
| Party identity, customer relationship, legal entity             | Party                               | A document customer references an active Party customer relationship (`SAL-CUST-2`) |
| Customer in its Sales role, credit limit, price list assignment | Sales                               | Tenant-local, email-normalized                                                      |
| Price lists, quotations, sales orders, deliveries               | Sales                               | PostgreSQL is the canonical source                                                  |
| Tax code selection and rates                                    | Tax                                 | Sales asks Tax for default codes; it computes no rate                               |
| Stock, availability, valuation, and movements                   | Inventory                           | Issued by Process on delivery (`SAL-DLV-2`); Sales item IDs are product references  |
| Invoices, credit notes, receivables                             | Billing                             | Billing invoices delivered quantity and answers credit exposure (`SAL-CREDIT-1`)    |
| Journals, accounts, periods                                     | Accounting                          | Reached only through Billing and Inventory postings                                 |
| Confirmation event envelope and outbox delivery                 | Messaging plus Sales event contract | Sales supplies event meaning; Messaging owns delivery                               |
| Delivery coordination across Sales and Inventory                | Process (`order_to_cash`)           | One transaction through public contracts                                            |

No package may mutate Sales tables except Sales. Consumers use the public Sales package contract and
must not import `db/schema/sales.ts`, private stores, or Drizzle query types.

## Aggregate model

### Customer

A Customer contains a UUIDv7 identity, tenant, trimmed nonblank name, trimmed lowercase nonblank
email unique in the tenant, and, for a document customer, the Party, relationship, and legal entity
(`SAL-CUST-2`), an optional price list, an optional group (`SAL-GROUP-1`), and an optional credit limit
(`SAL-CREDIT-1`). There is no
update, deletion, merge, contact history, or Party synchronization command. A retry with an unknown
response must reconcile by reading the record; it must not assume that no row was created.

### Quotation

A Quotation contains a UUIDv7 identity, tenant, customer and legal entity, status `draft`, `sent`,
`accepted`, `rejected`, or `expired`, a `validUntil` date, priced lines with list price, discount,
net unit price, and tax code, a document number from sending (`SAL-NUM-1`), and a derived total
(`SAL-QUOT-1`, `SAL-QUOT-2`). Revision of a sent
quotation and external customer acceptance are not supported.

### SalesOrder

A SalesOrder contains:

- UUIDv7 identity;
- tenant identity;
- tenant-local Customer identity;
- an optional tenant-local Quotation identity matching the same Customer;
- status `draft`, `confirmed`, or `cancelled`;
- a document number from confirmation (`SAL-NUM-1`);
- confirmation timestamp and idempotency identity after confirmation;
- at least one immutable order line at the public snapshot boundary;
- opaque Inventory item UUIDs, positive PostgreSQL-bigint quantities, and exact two-decimal unit
  prices;
- a server-derived exact two-decimal total.

The public order DTO exposes line values, but not the private confirmation idempotency key. The
total is never accepted as an independent create input. Confirmed and cancelled orders preserve
their line snapshots and derived total.

## Lifecycle and capabilities

```text
absent -> draft -> confirmed -> cancelled
```

Only the transitions below are active:

| Operation              | Preconditions and effect                                                                                                                     | Capability               | Retry / failure behavior                                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| list customers         | Return at most 200 tenant-local customers, optionally searched by the start of words of the name or e-mail                                   | `sales.customer.read`    | Safe repeat; foreign tenant rows are excluded                                                                                                    |
| get customer           | Return one tenant-local customer                                                                                                             | `sales.customer.read`    | Foreign tenant and missing records become `CustomerNotFound`                                                                                     |
| create customer        | Normalize and persist a tenant-local customer                                                                                                | `sales.customer.create`  | Tenant-email uniqueness maps to `CustomerAlreadyExists`                                                                                          |
| list quotations        | Return at most 200 tenant-local quotations, optionally filtered by customer/status                                                           | `sales.quotation.read`   | Safe repeat                                                                                                                                      |
| get quotation          | Return one tenant-local quotation                                                                                                            | `sales.quotation.read`   | Missing or foreign tenant records become `QuotationNotFound`                                                                                     |
| create quotation       | Require a tenant-local customer and persist a draft quotation                                                                                | `sales.quotation.create` | Missing customer becomes `CustomerNotFound`; no create idempotency key is stored                                                                 |
| list orders            | Return at most 200 tenant-local orders, optionally filtered by customer/status, with lines                                                   | `sales.order.read`       | Safe repeat; lines are loaded under the same tenant scope                                                                                        |
| get order              | Return one tenant-local order with lines                                                                                                     | `sales.order.read`       | Missing or foreign tenant records become `SalesOrderNotFound`                                                                                    |
| create order           | Require a tenant-local customer; if supplied, lock and validate the quotation/customer relationship; persist header and all lines atomically | `sales.order.create`     | Relational failures map to `CustomerNotFound`, `QuotationNotFound`, or `QuotationCustomerMismatch`; no create idempotency key is stored          |
| confirm order          | Lock the order, verify `draft`, record confirmation identity/time, and append `SalesOrderConfirmedEvent` in the owner transaction            | `sales.order.confirm`    | Same order and key return the existing result; conflicting reuse maps to `SalesOrderConfirmationIdempotencyConflict`; event replay is idempotent |
| cancel confirmed order | Lock the order and change `confirmed -> cancelled`; preserve confirmation metadata and lines                                                 | `sales.order.cancel`     | Cancellation is naturally idempotent for an already-cancelled order; draft/cross-tenant/missing cases fail typed                                 |

Authentication does not grant a capability. Authorization is evaluated before every protected read
or write and is tenant-scoped. The capability catalog remains closed and deny-by-default.

## Invariants and exact arithmetic

- Every stored identity is UUIDv7; existing UUIDv4 rows are not rewritten solely for version.
- Customer, quotation, order, and line references are tenant-local through composite constraints.
- Customer emails are trimmed and lowercased before persistence.
- Order quantities are positive decimal integer strings within PostgreSQL signed `BIGINT` range.
- Unit prices and totals use the shared `FinancialMajorAmount` boundary and exact two-decimal
  semantics. Sales uses `bigint` minor-unit arithmetic; floating point and implicit rounding are
  forbidden.
- `order.total = sum(quantity * unitPrice)` is validated by the public schema and enforced by the
  database transaction boundary.
- Draft orders have no confirmation timestamp. Confirmed and cancelled orders preserve confirmation
  metadata; status transitions cannot reopen a terminal order.
- Confirmed and cancelled order headers and lines are immutable except for the permitted terminal
  cancellation status change.
- The browser validates shape and tenant identity of responses, but backend state remains
  authoritative.

The amount schema and conversion utility are shared from the foundation boundary. Sales must not add
an independent decimal regex or money parser.

## Transactions, concurrency, and recovery

Customer and quotation creation use owner persistence with database constraint translation. Order
creation writes the header and all lines in one transaction, deriving the total from the submitted
lines. A failed line insert cannot leave a draft header behind.

Confirmation locks the order, reads its lines, checks status and idempotency, updates the header,
and invokes the Sales event append through Messaging in the same transaction boundary. A lost
response is resolved by reading the order or retrying the same idempotency key. A different key is
never invented for an uncertain confirmation.

Cancellation locks the order and serializes concurrent terminal updates. It has no separate
idempotency key because the current operation has no external side effect beyond the owner-local
terminal status; any future Inventory, Accounting, external-provider, or compensation effect must
introduce a new reviewed contract rather than silently extending this command.

The frontend uses non-optimistic mutations. After success it invalidates affected tenant-scoped
queries; after a network or malformed mutation response it reports an unknown outcome and offers a
reload/reconciliation path before retry. It never fabricates a local customer, quotation, or order.

## Public API and frontend boundary

The module's routes are declared in [`http.ts`](./http.ts) (ADR-0094), which is the authoritative
list; this document does not repeat it. Handlers decode transport input, obtain the principal and
tenant context, call only the public services, and encode tagged failures. The browser workspace uses
generated contracts from `tooling/frontend/contracts.ts`, scopes its cache by tenant, and reports an
unknown mutation outcome with a reload path instead of fabricating a local record.

## Events and cross-domain evolution

Sales publishes the typed `SalesOrderConfirmedEvent` only after the confirmation transaction has
accepted the order. The event carries the order ID and exact total with tenant, actor, command,
correlation, causation, and idempotency metadata. Consumers must treat it as an at-least-once
committed fact and remain idempotent. It is not evidence of a delivery, stock issue, or invoice;
deliveries are coordinated synchronously by Process (`SAL-DLV-2`) and Sales publishes no delivery
event.

## Maturity and deferred scope

Not supported, and not to be inferred from generic ERP expectations:

- customer update, deletion, merge, or contacts;
- quotation revision after sending, and external customer acceptance;
- order editing after creation, discounts outside quotation lines, multiple currencies, or payment
  terms on the order;
- customer returns: a customer credit note neither returns stock nor makes delivered quantity
  invoiceable again (Billing);
- external customer or provider transmission.

Add a contract, owner decision, authorization capability, invariant test, and recovery rule before
activating one.

## Implementation map

| Concern                                 | Owner path                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------- |
| Public schemas and service contract     | `erp/modules/sales/src/contract.ts`                                                 |
| Public tagged errors                    | `erp/modules/sales/src/errors.ts`                                                   |
| Service authorization and orchestration | `erp/modules/sales/src/service.ts`                                                  |
| Semantic persistence port               | `erp/modules/sales/src/store.ts`                                                    |
| PostgreSQL implementation               | `erp/modules/sales/src/postgres.ts`                                                 |
| Deterministic memory implementation     | `erp/modules/sales/src/memory.ts`                                                   |
| Named production/test layers            | `erp/modules/sales/src/layers.ts`                                                   |
| Public package exports                  | `erp/modules/sales/mod.ts`                                                          |
| Capability constants                    | `erp/modules/sales/src/capabilities.ts`                                             |
| Drizzle schema                          | `db/schema/sales.ts`                                                                |
| HTTP group, handlers, error mapping     | `erp/modules/sales/http.ts`                                                         |
| Document flow service                   | `erp/modules/sales/src/documents.ts`, `erp/modules/sales/src/documents-contract.ts` |
| Delivery with stock issue               | `erp/modules/process/src/order-to-cash.ts`                                          |
| Generated browser contracts             | `tooling/frontend/contracts.ts`, `apps/web/src/shared/contracts/generated/sales.ts` |
| Browser service/query/workspace         | `apps/web/src/features/sales/`, `apps/web/src/app/modules/sales.tsx`                |
| Domain contract tests                   | `erp/modules/sales/tests/sales.test.ts`                                             |
| PostgreSQL invariant/publication tests  | `erp/modules/sales/tests/sales.postgres.test.ts`                                    |
| HTTP contract test                      | `erp/runtime/api/sales.integration.test.ts`                                         |
| Browser/Axe workflow test               | `tests/frontend/sales-workflow.test.ts`                                             |

Persistence tables, confirmation keys, repository implementations, event delivery infrastructure,
and database error details remain private to their owning boundaries.
