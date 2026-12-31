# ADR-0154: Capture Invoice Facts at Issuance

- Status: Accepted
- Date: 2026-12-03
- Implementation: Implemented
- Implemented in: `64298da1` (2026-12-04)
- Amends: ADR-0102 (due dates for invoices with issued snapshots)
- Compatible with: ADR-0099, ADR-0102, ADR-0110, ADR-0122
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0289 (due dates of supplier bills)
- Changes: `docs/architecture/document-rendering.md`, `docs/roadmap/README.md`

## Context

[ADR-0099](./0099-make-sales-customers-party-roles.md) assigns addresses to Party and commercial
pricing to Sales. [ADR-0102](./0102-split-billing-and-settlement.md) assigns payment terms to
Settlement and posted invoices to Billing. Accounting owns the legal entity's base currency under
[ADR-0021](./0021-define-p0-scope-and-identity-model.md). None of these decisions establishes the
currency of an already priced order. Sales price lists carry a currency, but the order fulfillment
contract delivers unit prices without currency provenance. Reading a customer's current price list
or the legal entity's current accounting configuration cannot establish the currency of an old
price. Billing also cannot import Settlement directly because Settlement already depends on Billing.

[Document rendering](../architecture/document-rendering.md#41-document-snapshot) requires the
customer address, currency, and terms to come from the issued snapshot. Today the invoice evaluation
snapshot omits these facts. This decision concerns new Order-to-Cash customer invoices.

## Decision

1. **Sales records the currency of the agreed price.** Preserve the currency alongside the price
   as it becomes part of the quotation or order. A price-list price takes the list's currency at
   pricing time. A price entered without a list needs a declared currency at the same boundary.
   Conversion to an order and partial invoicing preserve that currency. For the first supported
   invoice profile, Billing rejects invoice posting with an explicit, actionable error when the
   order currency differs from the ledger base currency of the issuing legal entity. Orders in
   other currencies can still be created and confirmed. The invoicing action stays visible and
   explains the restriction. Mixed-currency invoicing and conversion need a separate decision.
2. **Party supplies the billing address.** Resolve the selected customer's primary address with
   purpose `billing` in the authorized issuance path. Copy its fields and source identity into the
   snapshot. Missing billing addresses need correction before issuance through this profile. A
   shipping address is a different fact. Party's address store already enforces at most one
   primary address per purpose. Extend the document-party operation with a narrow address
   projection and verify its ordering with primary-address replacement. The general contact book
   also reads contacts and bank accounts, which invoice capture does not need.
3. **Sales freezes the receivable payment terms at order confirmation.** Settlement supplies the
   party's assigned receivable terms, including their identity, display name where present and net
   days. Where no assignment exists, record the existing immediate-payment policy explicitly.
   Every invoice from an order copies the terms from the confirmed order. Only an invoice issued
   without an order takes its terms from Settlement at issuance. Billing calculates the due date
   once from the invoice date and the frozen terms and records their source. Use a narrow typed
   read port supplied by runtime composition to avoid dependencies back into Settlement. Read in
   the relevant transaction. Aging for new invoices uses the frozen due date. The Indonesian
   label for payment terms is "syarat pembayaran". "Termin" refers to milestone billing.
4. **Billing freezes the owner facts once.** Write the versioned snapshot with the posted invoice,
   journal, and existing committed event. A failed write rolls back all of them. A replay returns
   the same snapshot even after owner facts change. Rendering remains outside the posting
   transaction behind the existing job and activation gates. Existing invoices retain their
   historical records and print path unless trustworthy contemporaneous evidence is available
   under a separate migration decision.

Update the module rules alongside each corresponding implementation change. Existing evaluation
contracts describe current behavior until the issuance path is implemented. Renderer and SMTP
activation still require the applicable gates.

## Alternatives

- **Make base currency the pricing default for new orders.** This can be a smaller first profile
  if Sales explicitly adopts it at pricing time and persists the denomination. It still requires
  explicit treatment of existing prices and a check when the invoice posts.
- **Read current Settlement terms for an invoice from an order.** Rejected because it allows a
  later assignment to override the payment terms agreed on the confirmed order.
- **Resolve the PDF from live owner data.** Rejected because a later edit could change an already
  issued document.

## Validation

Exercise quotation-to-order and direct-order currency, partial invoices, rejection of currency that
the posting path cannot represent, absent owner facts, and access from another tenant. Use real
PostgreSQL tests to verify rollback and replay and to prove later updates to the price list, Party
address, and Settlement assignment leave issued PDF inputs and the frozen due date intact. Verify
that changing terms after order confirmation cannot change what its partial invoices inherit.
Verify that an invoice without an order captures its terms at issuance, and that aging uses the
frozen due date where present and retains documented legacy behavior where absent.
