# ADR-0188: Record Purchase Order Facts at Issuance

- Status: Accepted
- Implementation: Implemented (what an order prints; no renderer or screen uses it yet)
- Implemented in: `527616f2` (2026-12-24), `104764aa` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0104 (decision 1: what a priced purchase order records, and when it takes its legal entity)
- Compatible with: ADR-0095, ADR-0103, ADR-0125, ADR-0154, ADR-0173, ADR-0186, ADR-0187
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/procurement/RULES.md`, `erp/modules/accounting/RULES.md`,
  `docs/architecture/document-rendering.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../../erp/modules/procurement/RULES.md`](../../erp/modules/procurement/RULES.md)
> - Invoice facts at issuance: [`./0154-capture-invoice-facts-at-issuance.md`](./0154-capture-invoice-facts-at-issuance.md)
> - Grants for one legal entity: [`./0187-limit-role-grants-to-a-legal-entity.md`](./0187-limit-role-grants-to-a-legal-entity.md)
> - Analysis behind this decision: [`../document-designer/02-architecture.md`](../document-designer/02-architecture.md)

The owner documents change together with the implementation. Until then they describe current
behavior.

## Context

A confirmed purchase order cannot be printed truthfully from what it stores. It has no currency, its
lines have no position or unit, it keeps a tax code but no tax amount, and it keeps no names or
addresses, so a later change to the supplier or a product would change the printed order. It takes
its legal entity only at confirmation, which also keeps ADR-0187 from limiting purchasing to one
legal entity. Neither orders nor supplier prices say which currency their amounts are in, so a price
meant in a foreign currency is treated as the base currency and nobody can tell afterwards.

## Decision

### Currency

1. **An order and a supplier price state their currency.** The caller sends it; a screen may propose
   the base currency, visibly. A draft priced from a supplier price in another currency is refused.
2. **Until multi-currency is decided, the order's currency is the legal entity's base currency.**
   Drafting, asking for approval, and confirming refuse another one, so that a foreign amount is
   never compared with an approval threshold. Accounting answers the check under its own read
   capability: today's check needs the capability to post journals, which a purchaser does not have.

### What an order records

3. **The legal entity is stored when the draft is created**, from the supplier's relationship.
   Confirmation uses that stored entity for the number (ADR-0095) and the currency check.
4. **Each line records its position and unit of measure.** The unit is copied from the product,
   because a product's unit can change.
5. **`total` stays the sum before tax.** Approvals keep using it (ADR-0103, ADR-0125). The order adds
   a tax total and a grand total, and each line its net amount, tax rate, and tax amount, all from
   the Tax service. A line without a tax code is untaxed.
6. **Tax on an order is an estimate.** Confirmation computes it with the rate in force on the
   confirmation date, the UTC date that also dates the number; a draft shows it for today. Where no
   rate period covers the date, the tax code's own rate applies, as Tax already decides. A line whose
   tax code cannot be used refuses the confirmation and names the code. The supplier bill decides the
   tax that is due. An order with more lines than the tax calculation accepts is computed in parts,
   which changes no amount because tax is rounded per line.
7. **Both ways of creating an order follow these rules**, so that no order lacks the facts.

### Snapshot

8. **Confirmation writes one versioned snapshot** with a checksum, in its own transaction: currency,
   number, issuer and supplier names, addresses and identifiers, the supplier's document language
   (ADR-0186), lines, and totals. A failed write confirms nothing, and a replay returns the same
   snapshot.
9. **Both addresses are the party's primary `billing` address.** Party's read of document parties
   returns it for the supplier today and is extended with the issuer's address and both parties'
   identifiers. The snapshot keeps every identifier with its scheme.
10. **A missing address does not block confirmation.** The snapshot records that there is none. A
    purchase order is not a tax document.
11. **Each step needs the reads it takes**: the base currency to draft, ask for approval, and confirm;
    products and tax codes to draft and confirm; parties to confirm. The migration adds the missing
    ones to every role, and every direct capability grant, that already allows creating or confirming
    purchase orders, so that no one loses either.
12. **The confirmed event gets a new version** that carries the currency and the tax total.
    Communication, its only consumer, handles the new version and keeps accepting version 1, because
    events already committed may still be undelivered.

### Printing

13. A draft prints from current data, marked as a draft, and is stored as no document. A confirmed
    order prints from its snapshot, and a cancelled one from the same snapshot, marked as cancelled.

### Existing data

14. **Nothing is guessed into a confirmed or cancelled order.** It keeps no currency, unit, position,
    tax amount, or snapshot. It can still be received and billed as today. It has no official print;
    a print made from current data says so on its face, names what was not recorded, and is audited.
    An order without a legal entity prints no issuer.
15. **A draft is completed before it can be confirmed.** The migration fills its legal entity from
    the supplier's relationship, its line positions in the order they are read today, and its units
    from the products. A command records its currency: a draft has no cancel transition, so a draft
    that could not be completed would stay forever.
16. **A supplier price without a currency is not used.** A draft that would need it fails and names
    it, until someone allowed to set supplier prices saves it with a currency.

### Database

17. **PostgreSQL protects the recorded facts.** After confirmation the number, legal entity,
    currency, totals, and snapshot cannot change, also not while cancelling, and neither can the tax
    terms of the lines. Today cancellation can change the number and legal entity, and nothing
    protects the tax terms.

## Alternatives Considered

- **Assume the base currency for existing orders and prices.** Simple, and wrong for every price that
  was meant in another currency, with no way to find them later.
- **Read the facts when printing.** A later edit would change an issued order.
- **Make `total` include tax.** Approval thresholds, their recorded amounts, and the event would
  change their meaning.
- **Freeze the facts at the first print.** Two orders confirmed on one day could show data from
  different months.
- **Block confirmation without an address.** Orders that are confirmed today would stop.
- **Do not add capabilities to existing roles.** Access stays as narrow as it is, but drafting and
  confirmation stop working until an administrator edits each role.
- **A narrow facts query that the confirmation itself authorizes.** No role gains access to shared
  records, but each owner module needs an operation that trusts Procurement's check instead of the
  person's capability, a pattern no module has today. Worth taking if limited purchasing roles matter
  before shared records can be read narrowly.

## Consequences

### Positive

- A confirmed order prints the same content however master data changes.
- Procurement drafts carry a legal entity, which ADR-0187 needs before its reads can be limited.

### Negative

- Clients that create orders or supplier prices must send a currency.
- Purchasing in a foreign currency is refused instead of being recorded as base currency.
- Roles that create or confirm orders gain read access to shared records. Those reads cannot be
  limited to a legal entity (ADR-0187 decision 3), so a purchaser limited to one entity needs a
  second, tenant-wide role for them.

### Risks

- A tenant with many supplier prices has to confirm their currency before drafting from them.
- The printed estimate can differ from the supplier's invoice.

## Validation

- An order without a currency, or in another currency, is refused at each of the three steps.
- Changing a party, product, unit, tax rate, or price after confirmation changes nothing printed.
- A failed snapshot write leaves the order a draft, without a number.
- PostgreSQL refuses a change to each protected fact, including during cancellation.
- Existing confirmed orders keep empty facts after the migration and can still be received and billed.

## Not decided here

Multi-currency, which party identifiers a printed order shows, document templates, the renderer, and
the designer.

## Implementation status

Implemented as of 2026-12-24, in the Procurement service and the HTTP API; no screen prints an order
yet. The current rules are
[`PRC-CUR-1`](../../erp/modules/procurement/RULES.md#prc-cur-1-a-purchase-order-is-stated-in-its-legal-entitys-base-currency)
and
[`PRC-PO-5`](../../erp/modules/procurement/RULES.md#prc-po-5-an-order-records-the-position-unit-and-estimated-tax-of-its-lines).

- [x] Orders and supplier prices state their currency, the order's currency is its legal entity's
      base currency, and both ways of creating an order apply the rules (decisions 1, 2, and 7)
- [x] The legal entity is recorded on the draft and used when confirming (decision 3)
- [x] Drafts are completed and roles and grants get the reads the steps take; older confirmed and
      cancelled orders get nothing; a supplier price without a currency waits to be saved again
      (decisions 11, 15, and 16), for the facts above
- [x] PostgreSQL protects the number, legal entity, and currency after confirmation, also while
      cancelling (decision 17)
- [x] Line position and unit, and the draft completion of them (decisions 4 and 15)
- [x] Tax amounts and the protection of tax terms (decisions 5, 6, and 17)
- [x] The snapshot at confirmation and the new event version (decisions 8 to 10 and 12)
- [x] Printing: what an order prints, and the record of each unofficial copy (decisions 13 and 14)
