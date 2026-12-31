# ADR-0284: Give Data One Place in the Spine

- Status: Accepted
- Implementation: Not built (drawn in the mockups; the application follows from January 2027)
- Date: 2026-12-31
- Amends: ADR-0161 (decision 1, what the spine lists), ADR-0253 (decision 8, the group at the bottom)
- Compatible with: ADR-0021, ADR-0097, ADR-0099, ADR-0168, ADR-0251, ADR-0282, ADR-0283
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `docs/architecture/design-system.md`, `docs/design/tumaata/README.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - What the spine lists: [`./0161-place-work-outside-flows-by-its-access-pattern.md`](./0161-place-work-outside-flows-by-its-access-pattern.md)
> - Party and role: [`./0021-define-p0-scope-and-identity-model.md`](./0021-define-p0-scope-and-identity-model.md)
> - Customers: [`./0099-make-sales-customers-party-roles.md`](./0099-make-sales-customers-party-roles.md)

## Context

Customers, suppliers, products, and price lists had no place in the spine. They could be reached only from search or from a
document. They are used by the flows, but they are not a flow: they have no stages and no end.

## Decision

The maintainer chose this form on 2026-12-31, after four boards on the canvas.

1. **"Data" is one row in the group at the bottom of the spine.** The order there is Data, "Pantau alur", "Atur alur",
   "Pengaturan". The row is not under the heading "Alur", has no color of a flow, and has no count.
2. **It opens four lists in place:** "Pelanggan", "Pemasok", "Produk", and "Daftar harga". Data and the flows share one rule:
   one is open at a time. On the rail the lists stand in a floating menu.
3. **A row opens a list first, never one record.** One customer opens from the list, from search, or from a document, and
   its card leads back to the list.
4. **Customers and suppliers follow the legal entity in the top bar,** because they are roles of a party toward one legal
   entity. The page names that entity. Products belong to the tenant, and the page says that every legal entity uses them.
5. **One party with two roles is shown as one party.** The list and the card say "Juga pemasok" or "Juga pelanggan", with
   the number of the other role on the card.
6. **A list that the role may not read is not shown.** If no list is left, the row "Data" is not shown.
7. **Settings hold rules, Data holds records.** The tenant's own legal entities stay in "Pengaturan", under "Perusahaan".
   A new kind of record goes into Data only if several flows use it.

## Alternatives

Measured on the boards with three flows, in rows and in the height of the whole menu:

| Form | Rows, all closed | Rows, "Order ke kas" open | Height, open | Why not |
| --- | --- | --- | --- | --- |
| No place, as before | 8 | 10 | 623px | A person must know that search finds customers |
| The lists inside each flow | 8 | 13 | 774px | Data stands between stages, and shared data is listed more than once |
| One row "Data" (chosen) | 9 | 11 | 663px | |

"Data" under the heading "Alur" was drawn first and rejected, because data is not a flow.

## Consequences

- A customer is one step further away than with the lists inside "Order ke kas": the row "Data" opens first.
- The spine is one row longer for every role that reads one of the lists.
- Search still finds the lists and each record.
- The form was not tried with people yet.
- The cards of one supplier and of one product are not drawn.

## Implementation status

- [x] The mockups: the row on the work screens, the lists in `E28`, the card of a customer in `E12`, and search in `E5`
- [ ] The cards of one supplier and of one product
- [ ] The application, from January 2027
