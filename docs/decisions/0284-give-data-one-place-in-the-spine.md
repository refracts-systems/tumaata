# ADR-0284: Give Data One Place in the Spine

- Status: Accepted
- Implementation: Not built (drawn in the mockups; the application follows from January 2027)
- Date: 2026-12-31
- Amends: ADR-0161 (decision 1, what the spine lists), ADR-0253 (decision 8, the group at the bottom), ADR-0283
  (decision 1, data may replace the flows too)
- Compatible with: ADR-0021, ADR-0097, ADR-0099, ADR-0133, ADR-0162, ADR-0168, ADR-0251, ADR-0282
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `docs/architecture/design-system.md`, `docs/design/tumaata/README.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - What the spine lists: [`./0161-place-work-outside-flows-by-its-access-pattern.md`](./0161-place-work-outside-flows-by-its-access-pattern.md)
> - Party and role: [`./0021-define-p0-scope-and-identity-model.md`](./0021-define-p0-scope-and-identity-model.md)
> - Settings in the spine: [`./0283-let-settings-replace-the-spine.md`](./0283-let-settings-replace-the-spine.md)
> - Customers: [`./0099-make-sales-customers-party-roles.md`](./0099-make-sales-customers-party-roles.md)

## Context

Customers, suppliers, products, and price lists had no place in the spine. They could be reached only from search or from a
document. They are used by the flows, but they are not a flow: they have no stages and no end.

## Decision

The maintainer chose this form on 2026-12-31, after four boards on the canvas.

1. **"Data" is one row in the group at the bottom of the spine.** The order there is Data, "Pantau alur", "Atur alur",
   "Pengaturan". The row is not under the heading "Alur", has no color of a flow, and has no count.
2. **Up to four lists open in place:** "Pelanggan", "Pemasok", "Produk", and "Daftar harga". Data and the flows share one
   rule: one is open at a time. On the rail the lists stand in a floating menu.
3. **A row opens a list first, never one record.** One customer opens from the list, from search, or from a document, and
   its card leads back to the list.
4. **Customers and suppliers follow the legal entity in the top bar,** because they are roles of a party toward one legal
   entity. The page names that entity. Products belong to the tenant, and the page says that every legal entity uses them.
5. **One party with two roles is shown as one party.** The list and the card say "Juga pemasok" or "Juga pelanggan", with
   the number of the other role on the card.
6. **A list that the role may not read is not shown.** If no list is left, the row "Data" is not shown.
7. **Settings hold rules, Data holds records.** The tenant's own legal entities stay in "Pengaturan", under "Perusahaan".
   A new kind of record goes into Data only if several flows use it. A record that one flow or one application uses stays
   there, such as a recipe in production or a machine in maintenance.
8. **More than four lists take the place of the flows, in the form of settings (ADR-0283).** The count is of the lists that
   this person sees, whatever added them.
   - "Perlu tindakan" and the named way back stay at the top. The list keeps the full width and scrolls on its own.
   - The lists stand in groups with an icon: "Pihak" and "Barang dan harga". An add-on names the group of its list, and the
     page of the list names the add-on. There is no group for add-ons, because people look for a thing and not for its maker.
   - On a phone the lists are a page, and each list has "Semua data" at the top.
   - Unlike settings there is no search field, because the names are few. Search in the top bar finds each list.
9. **A list appears with its first record and then stays.** Before that, search and "+ Buat" lead to it. The form in rule 8
   therefore does not change back and forth.
10. **With a group in the top bar, one company is one row.** The row shows the number of legal entities and the sums, and
    opens to one line for each legal entity, which leads to the card there. Terms that differ say so. Only legal entities
    that the person may read count. A filter chooses one legal entity.
11. **On a short screen the bottom group stays in view,** and the flows scroll.

## Alternatives

Measured on the boards with three flows, in rows and in the height of the whole menu:

| Form | Rows, all closed | Rows, "Order ke kas" open | Height, open | Why not |
| --- | --- | --- | --- | --- |
| No place, as before | 8 | 10 | 623px | A person must know that search finds customers |
| The lists inside each flow | 8 | 13 | 774px | Data stands between stages, and shared data is listed more than once |
| One row "Data" (chosen) | 9 | 11 | 663px | |

For more than four lists, five pinned lists and "Semua data" were considered, like the flows in ADR-0168. The maintainer chose
the form of settings, which people know already and which shows every name.

"Data" under the heading "Alur" was drawn first and rejected, because data is not a flow.

## Consequences

- A customer is one step further away than with the lists inside "Order ke kas": the row "Data" opens first.
- The spine is one row longer for every role that reads one of the lists.
- Search still finds the lists and each record.
- With more than four lists, going from Data to another flow needs the way back first, as in settings.
- The fifth list changes the form of the menu for that person. This happens when an add-on is installed or first used.
- The fourteen companies in `docs/design/company-org-charts.md` were compared. Only a franchise network clearly needs a list
  beyond the four: its partners and their outlets.
- The form was not tried with people yet.

## Implementation status

- [x] The mockups: the row on the work screens, the lists in `E28` for a small company, a trader, a group, and a franchise
      network, the card of a customer in `E12`, and search in `E5`
- [ ] The cards of one supplier, product, partner, and outlet
- [ ] The bottom group in view on boards that are drawn in a frame of their own (`E9`, `E10`, `E12`, `E14`)
- [ ] The application, from January 2027
