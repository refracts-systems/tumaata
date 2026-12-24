# ADR-0188: Record Purchase Order Facts at Issuance

- Status: Proposed
- Implementation: Not built
- Date: 2026-12-24
- Amends: ADR-0104 (decision 1: what a priced purchase order records, and when it takes its legal entity)
- Compatible with: ADR-0095, ADR-0103, ADR-0125, ADR-0154, ADR-0173, ADR-0186, ADR-0187
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/procurement/RULES.md`, `docs/architecture/document-rendering.md`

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

3. **The legal entity is stored when the draft is created**, from the supplier's relationship. The
   number is still issued at confirmation (ADR-0095).
4. **Each line records its position and unit of measure.** The unit is copied from the product,
   because a product's unit can change.
5. **`total` stays the sum before tax.** Approvals keep using it (ADR-0103, ADR-0125). The order adds
   a tax total and a grand total, and each line its net amount, tax rate, and tax amount, all from
   the Tax service. A line without a tax code is untaxed.
6. **Tax on an order is an estimate**, computed with the rate in force on the confirmation date; a
   draft shows it for today. The supplier bill decides the tax that is due. An order with more lines
   than the tax calculation accepts is computed in parts, which changes no amount because tax is
   rounded per line.
7. **Both ways of creating an order follow these rules**, so that no order lacks the facts.

### Snapshot

8. **Confirmation writes one versioned snapshot** with a checksum, in its own transaction: currency,
   number, issuer and supplier names, addresses and identifiers, the supplier's document language
   (ADR-0186), lines, and totals. A failed write confirms nothing, and a replay returns the same
   snapshot.
9. **A missing address does not block confirmation.** The snapshot records that there is none. A
   purchase order is not a tax document.
10. **Confirming needs the reads the snapshot takes**, from Party, Product, and Tax. The migration
    adds them to each role that can confirm an order, so that no one loses the ability to confirm.
11. **The confirmed event gets a new version** that carries the currency and the tax total.
    Communication moves to it in the same change.

### Printing

12. A draft prints from current data, marked as a draft, and is stored as no document. A confirmed
    order prints from its snapshot, and a cancelled one from the same snapshot, marked as cancelled.

### Existing data

13. **Nothing is guessed into a confirmed or cancelled order.** It keeps no currency, unit, position,
    tax amount, or snapshot. It can still be received and billed as today. It has no official print;
    a print made from current data says so on its face, names what was not recorded, and is audited.
    An order without a legal entity prints no issuer.
14. **A draft is completed before it can be confirmed.** The migration fills its legal entity from
    the supplier's relationship, its line positions in the order they are read today, and its units
    from the products. A command records its currency, because a draft cannot be cancelled and made
    again.
15. **A supplier price without a currency is not used.** A draft that would need it fails and names
    it, until someone allowed to set supplier prices saves it with a currency.

### Database

16. **PostgreSQL protects the recorded facts.** After confirmation the number, legal entity,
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
- **Do not add capabilities to existing roles.** Access stays as narrow as it is, but confirmation
  stops working until an administrator edits each role.

## Consequences

### Positive

- A confirmed order prints the same content however master data changes.
- Procurement drafts carry a legal entity, which ADR-0187 needs before its reads can be limited.

### Negative

- Clients that create orders or supplier prices must send a currency.
- Purchasing in a foreign currency is refused instead of being recorded as base currency.
- Roles that confirm orders gain read access to shared records.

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

Not built yet.
