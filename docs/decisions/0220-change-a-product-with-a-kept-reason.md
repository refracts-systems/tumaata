# ADR-0220: Change a Product with a Kept Reason

- Status: Accepted
- Implementation: Implemented
- Implemented in: `155ace1f` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0097 (a product had an `active` flag that nothing could set and nothing read)
- Compatible with: ADR-0035, ADR-0123, ADR-0176, ADR-0217, ADR-0219
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/product/RULES.md`, `docs/documentation-boundaries.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Product rules: [`../../erp/modules/product/RULES.md`](../../erp/modules/product/RULES.md)

## Context

A product could be created and never changed. A name with a typing mistake stayed on every new document, a product
without a category could not follow an inspection rule (ADR-0219), and a discontinued product was offered for sale for
ever: `active` was stored and shown, but there was no way to set it and no document looked at it.

Dynamics 365 gives a product a
[lifecycle state](https://learn.microsoft.com/en-us/dynamics365/supply-chain/pim/product-lifecycle) that blocks chosen
processes, or allows them with a warning. SAP has
[material statuses](https://help.sap.com/saphelp_46c/helpdata/en/ff/515dd249d811d182b80000e829fbfe/content.htm) per
plant or for all plants that do the same for purchasing and inventory management. Both let a company configure every
process on its own, which also lets it block the receipt of goods that it has ordered.

## Decision

1. **The name, the category, and whether a product is used can change, with a reason.** One command,
   `POST /product/products/:id/changes`, names only what differs. Naming what it is already records nothing.
2. **The code, the type, and the unit never change.** Stock, prices, and quantities on every document mean what they
   mean because of them. Another unit is another product.
3. **Every change keeps what the product was**, why it changed, and who changed it. The database refuses a change
   without that record, and refuses to alter a record.
4. **An inactive product refuses new promises, and only those**: a quotation, a direct sales order, and a purchase
   order. An order from a quotation goes on, as do confirmations, receipts, deliveries, returns, and invoices. This is
   one fixed meaning, not a table of processes: a company never strands goods that are on their way.
5. **Changing is its own capability**, `product.product.change`. Whoever adds products does not thereby decide that
   one is no longer sold.
6. **An item of Inventory takes the new name in the same transaction.** Product offers the change to a follower and
   knows no module that uses it. Issued documents keep the name they were issued with.

## Alternatives

- **Edit the row and leave the history to the audit log.** The log says that a command ran, not what the name was.
- **States such as new, active, phasing out, and ended, each with its own processes.** More to configure, and the
  only question a document asks is still yes or no. Phasing out is an inactive product with stock left.
- **Let an inactive product be sold until its stock is gone.** A shop that wants this keeps it active for sales
  and stops buying it. A separate stop for purchasing is not built until someone asks.

## Consequences

- A quotation that was sent before a product was stopped can still become an order. It is a promise that was made.
- A product that moves to another category follows the inspection rule of that category from its next receipt.
- A misspelled unit can only be put right by a new product.

## Validation

- `tests/chains/product-changes.postgres.test.ts`: history, a repeated change, the capability, the name of the item,
  refused promises, a promise that goes on, and the database rules.
- `erp/modules/product/tests/product.test.ts`: the same command without a database.
