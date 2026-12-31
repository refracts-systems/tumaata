# Product Rules

> **Status:** Current rules owned by the Product module (ADR-0123). This file wins over ADR text for
> what the module does now; the ADRs named under each rule record why.
>
> **Does not own:** Stock and tracking of an item (`inventory`), prices (`sales`, `procurement`), or
> tax defaults (`tax`).

Each rule has an identifier that the test enforcing it names as `[ID]`, in a comment above the test
or in its title; `tests/architecture/modules.test.ts` fails when a rule has no such test or a test
names an unknown rule. A rule no test enforces says `unenforced`.

Why: [ADR-0097](../../../docs/decisions/0097-move-product-identity-to-a-product-module.md),
[ADR-0220](../../../docs/decisions/0220-change-a-product-with-a-kept-reason.md).

### `PRD-CHG-1` A product changes only with a reason, and keeps what it was

The name, the category, and whether a product is used may change. Each change stores the values from
before, the reason, and who made it; those records are only added. The code, the type, and the unit
never change. PostgreSQL refuses every other way to change a product.

### `PRD-ACT-1` Nothing new is promised with a product that is no longer used

A quotation, a direct sales order, and a purchase order refuse an inactive product with
`ProductInactive`. What was promised before goes on: an order from a quotation, a confirmation, a
receipt, a delivery, a return, and an invoice do not ask.

### `PRD-LIST-1` Products are listed by name for the whole company

`ProductList` lists the products of the tenant by name for `product.product.read`, with a tenant-wide grant. They filter by category, type,
unit, whether they are used, the day they were made, and the company's own fields. The legal entity of the question gives the
day and the currency only. Its views follow `BIL-LIST-4`, with `product.list_view.configure`.
Why: [ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `src/list.ts`; `tests/chains/master-lists.postgres.test.ts`.
