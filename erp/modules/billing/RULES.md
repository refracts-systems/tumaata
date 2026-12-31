# Billing Rules

> **Status:** Current rules owned by the Billing module (ADR-0123). This file wins over ADR text for
> what the module does now. It covers customer invoices, supplier bills, credit notes, settlement of
> open amounts, and invoice rendering staging; rendering architecture is owned by
> [`document-rendering.md`](../../../docs/architecture/document-rendering.md).

Each rule has an identifier that the test enforcing it names as `[ID]`, in a comment above the test
or in its title; `tests/architecture/modules.test.ts` fails when a rule has no such test or a test
names an unknown rule. A rule no test enforces says `unenforced`.

Why: [ADR-0110](../../../docs/decisions/0110-issue-invoices-as-immutable-numbered-artifacts-and-send-by-communication.md),
[ADR-0122](../../../docs/decisions/0122-stage-invoice-rendering-before-activation.md),
[ADR-0287](../../../docs/decisions/0287-render-stored-pdfs-with-the-same-engine.md).

### `BIL-RENDER-1` Invoice rendering is staged, not active

The render job, its migration, the artifact store, and the candidate worker exist for evaluation in
disposable nonproduction databases. No production runtime composes the worker, enqueues it from
invoice posting, exposes an artifact route, or sends customer email; the browser print sheet stays.
This is unenforced by a test; review of runtime composition is the check.

### `BIL-RENDER-2` One immutable, tenant-scoped artifact per issued invoice

A stored invoice has the form it prints in: the one its layout names, or the standard one. Staging refuses
any other (ADR-0287). PostgreSQL enforces the render input and artifact integrity: the artifact binds the invoice, snapshot
checksum, render fingerprint, versioned assets, renderer version, and output checksum, and staging
needs its capability.

## Documents, customer invoices, and open amounts

Why: [ADR-0095](../../../docs/decisions/0095-adopt-gapless-document-numbering.md),
[ADR-0102](../../../docs/decisions/0102-split-billing-and-settlement.md),
[ADR-0119](../../../docs/decisions/0119-date-tax-rates-with-periods-on-the-tax-code.md).

### `BIL-DOC-1` Every billing document is numbered, taxed, and posted in one transaction

A document gets a gapless number per legal entity and kind (`INV/`, `CN/`, `BILL/`, `DN/`), tax from
Tax at its tax date (the document date, or the credited document's date for a credit note), and one
journal posted at the document date; its open amount starts at its total. A repeated document id
returns the posted document. A bill, a request for its variance, or a credit note that names an id of
another kind, source, date, or supplier number is refused (`BillingDocumentIdInUse`). Lines are not
compared: the reply shows what was posted.

Phase 5 outcome (2026-11-24): this rule stays on its PostgreSQL transaction (ADR-0124). Its staged
Alchemy model was removed on 2026-11-24; it is in git history at `f157dc5b`.

### `BIL-INV-1` A customer invoice bills what may be charged and is not yet invoiced

`invoiceSalesOrder` (`billing.customer_invoice.create`) locks the order, requires it to be confirmed
(`SalesOrderInvalidState`), and invoices each line's chargeable quantity (`SAL-OBL-1`: delivered
or proven, less what is replaced or credited) less quantity already on customer invoices that no return
credited, at the order line's price and tax code; with nothing left it fails with
`NothingToInvoice`, so of two simultaneous invoices for the same deliveries only one posts. The
journal debits `receivable` with the total and credits `revenue` with the subtotal and `output_tax`
with the tax.

Phase 5 outcome (2026-11-24): this rule stays on its PostgreSQL transaction (ADR-0124). Its staged
Alchemy model was removed on 2026-11-24; it is in git history at `f157dc5b`.

### `BIL-EVENT-1` Issuing a customer invoice records one committed fact

Posting a new customer invoice appends `billing.invoice.issued` version 1 in the same transaction as
the invoice and journal. Replaying the invoice does not append a second event. Earlier invoices are
not backfilled, and this event does not initiate automatic email.

### `BIL-ISSUE-1` A priced order invoice has an immutable issuance snapshot

Billing checks the Sales currency against the legal entity's ledger base currency. It requires the
primary Party billing address, copies the confirmed payment terms and calculates the due date. It
stores the version 2 snapshot in the transaction that posts the invoice, journal and issued event.
Replay returns the same invoice for the same order and date. Reusing the invoice ID with a
different order or date conflicts. Orders recorded without currency retain legacy posting.
See [ADR-0154](../../../docs/decisions/0154-capture-invoice-facts-at-issuance.md).

### `BIL-PRINT-1` A customer invoice prints with the layout it was issued with

Billing releases a print layout for `billing.customer_invoice` (ADR-0173): optional fields
`due_date`, `payment_terms` and `billing_address`, and the line columns. Saving a layout
(`billing.print_layout.configure`) creates the next immutable version for the legal entity; a save
from an older version, or naming anything Billing did not release, is refused. Posting a customer
invoice records the active version, and every later print of it uses that version; an invoice
issued before any layout, and every other billing document, prints with the built-in sheet.
A legal entity keeps up to eight named layouts (ADR-0175). The first save makes the default. Every other
layout is for one customer, one customer group, or one party language, or is chosen when printing; two
layouts never share a rule or a name. Posting records the first match in that order, else the default.
The group is the customer's group in Sales and the language is the one Party records (ADR-0186), both at
posting; an order without a recorded currency matches no language. A layout chosen when
printing applies to that print only, in the version active when the invoice was issued, and is refused
when the invoice is older than the layout. The default cannot be removed or get another rule; a removed
layout selects nothing, and the invoices issued with it still print with it.

Reading a layout needs `billing.document.read`; both reading and saving also look up the legal
entity through Party, so the caller needs `party.read` too.

### `BIL-FORM-1` A customer invoice can print in a form the tenant designed

Billing releases the fields of `billing.customer_invoice` to form templates (ADR-0235), with invented
invoices to design against and a standard form to start from. `billing.document_template.design` reads and
changes drafts and adds images, and `billing.document_template.publish` publishes and archives.

- A draft may be incomplete. Publishing checks it against the released fields and the images of the tenant,
  and makes an immutable version of the revision that was named; a save or publication from an older
  revision is refused.
- A print layout names a published version of this tenant and document type, or none. The layout an invoice
  recorded decides its form, so a reprint uses the same version ([`BIL-PRINT-1`](#bil-print-1-a-customer-invoice-prints-with-the-layout-it-was-issued-with)).
- The form is filled from the issuance snapshot, never from current records. An invoice without a snapshot
  prints with the browser sheet.
- An archived template leaves the list; the versions that layouts name keep printing.

Why: [ADR-0235](../../../docs/decisions/0235-design-documents-with-one-wasm-layout-engine.md).
Enforced by: `framework/modules/document-templates/src/service.ts`; the
`print_layout_versions_form_fkey` key; the `template_versions_immutable_trigger` trigger;
`tests/document-templates.postgres.test.ts` and `tests/print-layout.postgres.test.ts`.

### `BIL-FORM-2` A form is simple or advanced for good

A form's level is fixed when it is made (ADR-0237). A simple form holds closed settings of the frame that
Billing releases, and an advanced form holds a whole template.

- A save with a draft of the other level is refused, by the service and by the database.
- `develop` makes a new advanced form from what a simple form builds, and records the simple form and its
  revision. The simple form stays, and neither follows the other. There is no way back.
- Publishing a simple form is refused while its columns do not fit its paper. The version holds the
  template the settings built, so printing does not know the level.

Why: [ADR-0237](../../../docs/decisions/0237-keep-simple-and-advanced-forms-apart.md).
Enforced by: `framework/modules/document-templates/src/service.ts`; the
`document_templates_level_fixed` trigger; `tests/form-levels.postgres.test.ts`.

### `BIL-FORM-3` A program writes a form under the rights of its user

A program that works for a person reads the shape of a form, checks a draft, and edits parts by their ids
(ADR-0238), all with `billing.document_template.design`. Every edit of one request is applied, or none.
Publishing stays with `billing.document_template.publish`, so a program without it only leaves drafts.

Why: [ADR-0238](../../../docs/decisions/0238-let-programs-write-forms-by-their-parts.md).
Enforced by: `framework/foundation/document-template/edit.ts`,
`framework/modules/document-templates/src/service.ts`; `tests/form-levels.postgres.test.ts`.

### `BIL-SET-1` A settlement never takes more than the open amount

`applySettlement` (`billing.settlement.apply`) lowers a document's open amount by the settled amount
and records the source (a Settlement payment or a credit note). More than the open amount fails with
`SettlementExceedsOpenAmount`; the same source again returns the document when the amount is the
same and fails with `SettlementConflict` otherwise.

A held supplier bill (`BIL-BILL-2`) is not settled by a payment, an advance, or a withholding
(`BillPaymentHeld`). A credit note is applied to it.

`releaseSettlement` opens again what one source settled, when the module that owns the source cancels it:
the settlement stays, and an opposite one is added under the same id, on or after its day. Releasing twice
changes nothing (ADR-0208).
Proved by: `tests/settlement.proof.ts` ([ADR-0291](../../../docs/decisions/0291-prove-the-pure-money-and-stock-decisions.md)).

### `BIL-READ-1` A document is read in its own legal entity

`billing.document.read` can be given for one legal entity
([ADR-0187](../../../docs/decisions/0187-limit-role-grants-to-a-legal-entity.md)). A document, its files,
its print layout, and a report of another entity are refused. A search by number or id leaves the other
entities' documents out. Asking for the billed quantity of order lines is refused when another entity
billed one of them, because a missing line would read as not billed. An imported file without an invoice
has no legal entity and needs a tenant-wide grant.

### `BIL-ENT-1` A document is issued, credited, and settled in its own legal entity

The capabilities to invoice, bill, credit, settle, load opening items, and import a file can be given
for one legal entity ([ADR-0187](../../../docs/decisions/0187-limit-role-grants-to-a-legal-entity.md)).
The entity is that of the order, the purchase order, or the document, never of the request. An id the
caller chose that already names a document of another entity is refused. An imported file without an
invoice needs a tenant-wide grant, and so do print layouts of the tenant.
Enforced by: `src/service.ts`, `src/opening-items.ts`, and `src/render-service.ts`;
`tests/chains/limited-billing-commands.postgres.test.ts`.

### `BIL-OPEN-1` Open items are as of a date

`listOpenItems` reports each document's total less the settlements dated on or before the as-of
date, which is what Settlement's aging uses, so aging at a date equals the control account at that
date.

## Documents of the previous system

Why: [ADR-0117](../../../docs/decisions/0117-load-opening-positions-against-migration-clearing.md).

### `BIL-OPENING-1` An open document is carried at its open amount against migration clearing

`loadItem` (`billing.opening_item.load`) takes one invoice, bill, or credit note that is open at the
cutover, with the number, dates, and party it has in the previous system. It posts the document's
role against `migration_clearing`, dated at the cutover, in the transaction that stores it. The total
is the amount still open, without tax, because the previous system declared the tax. A document other
than a credit note needs its due date, and its currency must be the ledger's
(`DocumentCurrencyMismatch`). No `billing.invoice.issued` event is recorded. The same id with the same content returns
the loaded item; other content fails with `OpeningItemConflict`. The same number of the same party and
kind under another id fails with `OpeningItemAlreadyLoaded`. The number does not take part in tumaata's
own numbering, and two parties may share it. An advance payment is loaded as a credit note.

### `BIL-OPENING-2` An opening item counts from the cutover, and is no trade

Open items, aging, and the customer statement show it from the cutover date, so they equal the control
account on any date. It counts in the open amounts, the credit exposure, and the flow stages, but not
in net sales, the largest invoices, or the trade with a counterparty.

### `BIL-OPENING-3` tumaata neither prints nor credits a document it did not issue

Printing or crediting an opening item fails with `DocumentNotIssuedHere`; it has no lines. The original
file can be kept with it as an imported artifact (ADR-0120). A correction after the cutover is a payment
or a new opening credit note.

## The list of supplier bills

Why: [ADR-0288](../../../docs/decisions/0288-filter-every-list-from-fields-its-owner-declares.md).

### `BIL-LIST-1` The bill list filters by the fields that Billing declares

`BillListService` lists the supplier bills of one legal entity, the newest first, for `billing.document.read`. It
takes conditions on the supplier, the bill date, the due date, the total, the open amount, whether the bill is open or settled, and
what it was held for when it was posted. Every condition has to hold; the values of one are alternatives. A field, an
operator, or a value that the list does not have is refused with what it does have (`ListConditionRefused`), and an
amount always names the currency of the legal entity. A page continues after its last bill. A total and a count per
value stop at 1,000 and say that there are more. A hold that an approval ended stays in "held for", because the decision is Approvals' own.

### `BIL-LIST-2` A condition on the content is about one line, and the list names that line

The product, the quantity, and the unit price of a line filter the bills too. Conditions on them hold for one and the
same line, and "does not contain" means that no line has the value. The list gives the first line that matched with
the number of further ones. Bills per product are counted only for the products that the caller names, at most 20.

### `BIL-LIST-3` A company's own fields stand beside a posted bill

Billing releases custom fields for `billing.supplier_bill` (ADR-0109). `billing.custom_field.configure` changes the
fields, and `billing.supplier_bill.create` writes the values, in the legal entity of the bill. They are no part of the
posted bill, so they can change after it. The list filters by all of them but text, by the operators of their kind.

### `BIL-LIST-4` A saved view keeps a question about a list, and grants no right

A view is one of Tumaata (`src/list-views.ts`), of the company, or of one person. Whoever reads a list keeps up to 100 own
views of it; `billing.list_view.configure` changes those of the company for the lists of Billing, for everybody or for one role. A
view keeps conditions and columns, never the words of the search box, and a relative date stays relative. Only conditions that the
list takes from this person can be saved. One that stopped working is named in `problems`, and the list refuses it, so the view
shows no rows until it is taken out. Somebody else's view is not found. A person pins up to four, and until then the first four
of Tumaata stand above the list. A person also keeps the columns of a list, which count for every view without its own.
Why: [ADR-0288](../../../docs/decisions/0288-filter-every-list-from-fields-its-owner-declares.md),
[ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `framework/modules/list-views`; `tests/chains/bill-views.postgres.test.ts`,
`tests/chains/master-lists.postgres.test.ts`.

### `BIL-LIST-5` Customer invoices have a list like that of the bills

`InvoiceListService` lists the customer invoices of one legal entity, the newest first, for `billing.document.read`. They
filter by customer, invoice date, due date, total, open amount, whether they are open or settled, and by one line as in
`BIL-LIST-2`. Credit notes are not in it. It has no fields of the company yet.
Why: [ADR-0288](../../../docs/decisions/0288-filter-every-list-from-fields-its-owner-declares.md).
Enforced by: `src/bill-list.ts`; `tests/chains/document-lists.postgres.test.ts`,
`tests/chains/limited-billing-reads.postgres.test.ts`.

### `BIL-LIST-6` Credit notes have two lists, one per side

`CreditNoteLists` lists the credit notes given to customers and those got from suppliers, of one legal entity, the newest first, for
`billing.document.read`. They filter by the party, day, total, what is left of them, whether something is left, the document
they correct, and one line as in `BIL-LIST-2`.
Why: [ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `src/bill-list.ts`; `tests/chains/master-lists.postgres.test.ts`.

### `BIL-LIST-7` Billing tells what a party owes only to who may read its documents

`PartyBalances` answers the lists of customers and suppliers: the unpaid invoices or bills of a party, and the part past its due date
on the day of the legal entity. Credit notes and advances are not taken off. Without `billing.document.read` in that legal
entity there is no answer, and the lists have no such field.
Why: [ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `src/party-balances.ts`; `tests/chains/master-lists.postgres.test.ts`.

## Supplier bills and credit notes

Why: [ADR-0102](../../../docs/decisions/0102-split-billing-and-settlement.md),
[ADR-0103](../../../docs/decisions/0103-adopt-threshold-approvals-with-separation-of-duties.md),
[ADR-0104](../../../docs/decisions/0104-adopt-valued-procure-to-pay-documents.md).

### `BIL-BILL-1` A supplier bill on an order is posted, whatever it asks

`billPurchaseOrder` (`billing.supplier_bill.create`) locks the confirmed purchase order and matches each line against
Procurement's view of it: received less returned, less what earlier bills took net of supplier credit notes. What the
supplier asks is a debt from the day of the bill, so a unit that is not here or costs more is posted too. Only a line
that is not on the order is refused (`BillLineNotOnOrder`). A repeated bill id returns the posted bill.
Why: [ADR-0260](../../../docs/decisions/0260-post-a-bill-that-differs-and-hold-its-payment.md).
Enforced by: `src/matching.ts` (`matchBill`); property tests in `tests/matching.test.ts`; the
procure-to-pay chain test.

### `BIL-BILL-2` The payment of a bill that differs or looks like another is held

The difference of a bill is the value of the units that are not here, at the billed price, plus what the units that are
here cost more than on the order. A lower price is no difference. The payment is held when the difference is above the
tolerance: the smaller of a percentage of the order value of the billed lines and an amount
(`billing.bill_control.configure`, for each legal entity; 2 percent and 500,000 until it is set). Setting it, or what
happens with look-alike bills, needs a reason, which is kept ([ADR-0277](../../../docs/decisions/0277-keep-why-a-rule-changed.md)). It is held as well
when the bill looks like an earlier one of the supplier and the legal entity holds such a bill (`BIL-BILL-5`).

`billing.bill_holds` keeps the reasons, and PostgreSQL lets a row change once, when the hold ends:

- **By itself.** A receipt (`BillingFollowsReceiptsLive`) or a credit note brings the difference within the tolerance that
  counted at posting, and no bill it looked like is left. Units go to the bills of an order in the order they were posted.
  A request that still waits is closed.
- **By approval.** `billing.supplier_bill_variance` is asked in the transaction that posts the bill, for the difference, or
  for the whole bill when it may be a second one. The requester cannot approve it. A rejection leaves the hold.
  Its approver can take it back, and the bill is held again, until a payment settles the bill ([ADR-0276](../../../docs/decisions/0276-let-an-approver-take-back-a-decision-until-it-is-used.md)).

When no policy step covers the amount nobody is asked, and `requestBillVariance` asks later; until a step exists it fails
with `BillVariancePolicyMissing`. A bill posted before this rule has no hold.
Why: [ADR-0260](../../../docs/decisions/0260-post-a-bill-that-differs-and-hold-its-payment.md).
Enforced by: `src/bill-holds.ts`; `tests/chains/supplier-bills.postgres.test.ts`.

### `BIL-BILL-3` A supplier bill posts GRNI at the purchase price and the rest to variance

The journal debits `goods_received_not_invoiced` with every billed unit at the purchase order price, debits (or
credits) `purchase_price_variance` with the subtotal less that value, debits `input_tax` with the tax, and credits
`payable` with the total. Units billed before they are received stay there as a debit until their receipt clears it.

### `BIL-BILL-4` One supplier's invoice number stands on one bill

Within a legal entity a second bill of the same supplier with the same number fails with
`SupplierInvoiceAlreadyBilled`, which names the bill that has it. Capital letters and spaces make no difference. The key of
`billing.supplier_references` decides between two bills posted at once. A bill loaded at the cutover holds its number too,
so loading one that is already billed fails with `OpeningItemAlreadyLoaded`, and the dry run says so. Crediting the bill in
full frees the number. Where two bills shared a number before this rule, the earliest one holds it. A legal entity can hold
the payment of the second bill instead of refusing it (`BIL-BILL-5`); then the row of the second says that it is repeated,
and the number is free when both are credited in full. An opening item is always refused.
Why: [ADR-0259](../../../docs/decisions/0259-refuse-the-same-supplier-invoice-twice.md).

### `BIL-BILL-5` A legal entity chooses what happens with a bill that looks like another

A bill is compared with the bills of the supplier in the legal entity that are not credited in full. Every case has one
action: `warn` posts the bill, `hold` posts it and holds its payment (`BIL-BILL-2`), `refuse` fails with
`SupplierInvoiceAlreadyBilled`, which names the other bill and the case. The strictest action counts.

- `same_number`: the same number as in `BIL-BILL-4`. Refused by default, and at least held.
- `other_writing`: the same number without punctuation and leading zeros. Held by default.
- `one_character`: the same date and total, and a number one character apart. Held by default.
- `same_day_total`: the same date and total, and any other number. A warning by default.

`configureBillLookalikeRules` (`billing.bill_control.configure`) adds a row to `billing.bill_lookalike_rules`; the last row
counts from the next bill on. `billing.bill_lookalikes` keeps every likeness that did not refuse the bill, with at most five
warnings for one bill. PostgreSQL lets no row of the two tables change. `checkSupplierInvoice`
(`billing.supplier_bill.create`) gives the same answer before posting.
Why: [ADR-0261](../../../docs/decisions/0261-choose-what-happens-with-a-bill-that-looks-like-another.md).
Enforced by: `src/supplier-references.ts`; the `bill_lookalike_rules_values_check` constraint;
`tests/chains/supplier-bills.postgres.test.ts`.

### `BIL-BILL-6` One supplier can be treated differently until a day

`setBillException` (`billing.bill_control.configure`) sets one or more of the four cases of `BIL-BILL-5` for one supplier
in one legal entity, with a reason and a last day. It wins over the setting of the legal entity, and a case it leaves out
follows that setting. The limits are the same: the same number is at least held, and no case is ignored. The last day is
today or later, and at most 366 days away (`BillExceptionPeriodInvalid`), by the clock of the legal entity; after it the
setting counts again without anybody doing anything. `endBillException` ends it at once, with a reason.

Every change is a row in `billing.bill_exceptions` that PostgreSQL lets nobody change, and the last one of a supplier
counts. A likeness that was found names the exception that chose its action.
Why: [ADR-0264](../../../docs/decisions/0264-treat-one-supplier-differently-until-a-day.md).
Enforced by: `src/bill-exceptions.ts`, `src/supplier-references.ts`; the `bill_exceptions_values_check` constraint;
`tests/chains/supplier-bills.postgres.test.ts`.

### `BIL-BILL-7` One bill can ask for several orders of one supplier

`billPurchaseOrders` (`billing.supplier_bill.create`) posts one bill for lines of up to 50 orders of one supplier account;
orders of another account are refused (`BillOrdersOfOneSupplier`). The source of the bill is the supplier account and each
line names its order. The match of `BIL-BILL-1` runs for each order. The difference of `BIL-BILL-2` and its tolerance count
once, over the whole bill, and its one hold ends when nothing above the tolerance is left on any of its orders. A bill for
one order is the same as one of `billPurchaseOrder`.
Why: [ADR-0281](../../../docs/decisions/0281-let-one-document-cover-several-orders.md).
Enforced by: `src/bill-orders.ts`, `src/bill-holds.ts`; `tests/chains/supplier-bills.postgres.test.ts`.

### `BIL-BILL-8` A supplier bill keeps the due date it was posted with

The due date is the one on the supplier's paper (`dueDate`), or else the bill date plus the days of the supplier's payable
terms on that day; without terms the bill is due at once. One before the bill date is refused (`BillDueBeforeItsDate`), and
PostgreSQL refuses a bill without a due date. It never changes, also when the terms do. Settlement keeps the terms, and
the runtime brings them through `BillPayableTerms`.
Why: [ADR-0289](../../../docs/decisions/0289-keep-the-due-date-of-a-supplier-bill.md).
Enforced by: `src/bill-terms.ts`; `invoices_issued_snapshot_check`; `tests/chains/bill-list.postgres.test.ts`.

### `BIL-MISSING-1` Goods that were billed and never came are decided by two people

`listMissingGoods` (`billing.document.read`) shows the units of an order that are billed, less credit notes, and not here,
less what went back, with the oldest bill they wait on. Their value at the price of the order is a debit on goods received
not invoiced, and nothing else takes it off. Goods that went back to the supplier without a credit note are among them.

`requestMissingGoods` (`billing.missing_goods.clear`) says for each line how many units are a `claim` on the supplier or a
`loss`, and why. More than is open is refused (`GoodsNotMissing`). It is the approval subject `billing.missing_goods` with
the measure `outcome`; without a step that covers it, it is refused (`MissingGoodsPolicyMissing`), because nobody takes
value out of the books alone. `clearMissingGoods` posts it once it is approved (`MissingGoodsApprovalRequired`) and when
the units are still missing, from goods received not invoiced to the role `supplier_claim` or `goods_not_received`.

The debt to the supplier and the hold on its payment do not change.
Why: [ADR-0263](../../../docs/decisions/0263-decide-about-goods-that-never-come.md).
Enforced by: `src/missing-goods.ts`; `billing.protect_missing_goods`; `tests/chains/missing-goods.postgres.test.ts`.

### `BIL-MISSING-2` Goods that come, or a credit note, undo the decision

A receipt or a credit note on the order puts back the units it explains, the newest decision first, on its own day and in
its own transaction, so it posts as if nothing had been decided. A request that asks for more than is missing then is
closed. `takeBackMissingGoods` puts back what is left with a reason, such as a claim that the supplier refuses; the units
are open again and can be decided anew. PostgreSQL refuses to change what was asked, posted, or put back.
Enforced by: `src/missing-goods.ts`, `src/receipts.ts`; `tests/chains/missing-goods.postgres.test.ts`.

### `BIL-MISSING-3` The tax code decides about the input tax of goods that never came

A clearing keeps which bills its units are from, the oldest first, with their input tax and what the tax code says of it
(`TAX-SUPPLY-1`), read when it is asked for. `review` and `stays` post nothing. With `falls_away` a claim is marked
`awaits_document`, and the credit note of the supplier takes the tax back; a loss posts the tax from `input_tax` to
`goods_not_received` together with the value, and the amount to approve is both. Units that are put back give their tax
back, first to the bill that is no longer short, and the parts add up to the whole.
Why: [ADR-0265](../../../docs/decisions/0265-let-a-tax-code-say-what-happens-without-a-supply.md).
Enforced by: `src/missing-goods-tax.ts`, `src/missing-goods.ts`; `billing.protect_missing_goods`;
`tests/chains/missing-goods.postgres.test.ts`.

### `BIL-CREDIT-1` A credit note credits at most what is left and reverses its document

`creditInvoice` (`billing.credit_note.create`) credits an invoice or supplier bill line by line,
never more than the document quantity less earlier credits (`CreditExceedsInvoice`); a credit note
cannot itself be credited. It reverses the document's journal (a supplier credit reverses GRNI at
the matched value, the price variance, and input tax), is applied to the document up to its open
amount with any remainder left open, and is idempotent by credit note id. Credited supplier
quantity becomes billable again; a customer credit note returns no stock and does not make
delivered quantity invoiceable again.
Enforced by: `src/matching.ts` (`creditShare`: the value returned after k credited units is rounded once, so no share is negative and the shares of any split sum to the matched value); the `invoice_lines_matched_value_check` constraint
(`matched_value >= 0`); property test in `tests/matching.test.ts` (total returned); the
procure-to-pay chain test.

### `BIL-CREDIT-2` The rest of a credit note is set off against another document of the same party

`applyCredit` (`billing.settlement.apply`) takes an amount off an open credit note and off an open invoice
(or supplier bill) of the same party, side, and legal entity, on a day on or after both
(`CreditNotApplicable`). Neither falls below zero (`SettlementExceedsOpenAmount`). Both are on one control
account already, so nothing is posted. The same amount asked again changes nothing; another amount for the
same two documents is refused (`SettlementConflict`).
Why: [ADR-0200](../../../docs/decisions/0200-keep-each-sales-obligation-as-its-own-fact.md).

### `BIL-MONTH-1` One invoice can join the deliveries of many orders, and says what it leaves out

`proposeCombinedInvoices` (`billing.customer_invoice.create`, and `sales.order.read` for the deliveries) shows
what could be invoiced up to a day: for one customer, or for every customer with one invoice a month. It is
computed each time and stored nowhere. Orders share an invoice only when party, currency, and payment terms
are the same. Quantities, prices, and tax codes are those of the orders. What is delivered but left out is
listed with its reason: `after_cutoff`, `not_proven`, `excluded` (somebody kept the delivery off), or
`facts_missing` (the order has no currency or terms, so it is invoiced by itself).

`postCombinedInvoice` posts one proposal, named by the fingerprint of its lines. When those are no longer
what is due, nothing is posted (`CombinedInvoiceChanged`). Each line names its order and delivery, so a
delivery is charged once, whether by this invoice or by `invoiceSalesOrder`. Returns credit such a line as any
other, and that never makes the units due again. The invoice date is on or after the last day covered.
Why: [ADR-0200](../../../docs/decisions/0200-keep-each-sales-obligation-as-its-own-fact.md).

### `BIL-RETURN-1` A return credits what it settled and an invoice charged

`creditReturn` (`billing.credit_note.create`) credits a customer return in Sales: the units its credit
lines have settled, but only as far as more is invoiced than may be charged. Units that were never
invoiced need no credit, so a return can end without one (`NothingToCredit`). The newest invoice is
credited first, with one credit note per invoice, which names the return as its source and is otherwise
`BIL-CREDIT-1`. Asked again, it credits only what came back since and returns every note of the return, so
no unit is credited twice. It takes the lock of the order's invoices.
Unlike a credit note without a return, it makes the quantity open again for what the order still owes.
Why: [ADR-0200](../../../docs/decisions/0200-keep-each-sales-obligation-as-its-own-fact.md).
Enforced by: `src/return-credits.ts`; `tests/chains/customer-returns.postgres.test.ts`.
