# ADR-0299: List Parties, Ledgers, and Stock Like Documents

- Status: Accepted
- Implementation: Partial (the server; the application follows from January 2027)
- Date: 2027-01-01
- Amends: ADR-0288 (decisions 6 and 7: where the routes of the views are, and columns that one person keeps)
- Compatible with: ADR-0015, ADR-0109, ADR-0187, ADR-0199, ADR-0201, ADR-0252, ADR-0289
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/plugin-architecture.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - How a list is filtered: [`./0288-filter-every-list-from-fields-its-owner-declares.md`](./0288-filter-every-list-from-fields-its-owner-declares.md)
> - Limits on a role: [`./0199-compose-access-from-scope-time-and-exception.md`](./0199-compose-access-from-scope-time-and-exception.md)
> - One search over the lists: [`./0300-search-numbers-and-names-by-asking-every-list.md`](./0300-search-numbers-and-names-by-asking-every-list.md)

## Context

ADR-0288 gave eight lists of documents one shape: pages, conditions, and counts. Customers, suppliers, products, journals, credit
notes, returns, and stock still had reads of their own, most with a maximum number of rows and no next page. Only the bill list had
saved views. The screens are built from January 2027, and one list part on the screen needs one answer from the server.

Three things did not fit the shape of ADR-0288:

- A customer or a product has no day. It is read by name.
- The customer screen shows what is open and overdue. That is Billing's fact, and a list never reads another module's tables.
- Stock belongs to a warehouse, and a role can be limited to one.

## Decision

1. **Every list has the shape of ADR-0288.** New are customers, suppliers, products, journals, the credit notes of customers, those of
   suppliers, returns from customers, returns to suppliers, stock, and stock movements.

2. **A list has one order, which its owner chooses:** the newest first, or by name. A page continues after the last name and its id, so two
   customers of one name stay apart. The mark of the next page says which order it is from, and a list refuses one of another order.

3. **What a party owes comes from Billing through a port that Party owns** (`PartyBalances`).
   - A page asks for the parties on it. A condition asks for the parties that owe something or are late, at most 10,000. With
     more, the list refuses the condition and says why.
   - It counts unpaid invoices or bills. It does not take off credit notes and advances that nobody has used, because using them is
     a decision. The customer's position ([ADR-0228](./0228-see-what-is-still-open-with-a-customer.md)) shows them.
   - Someone who may not read the documents of Billing gets no amount and no such field.

4. **Suppliers are listed by Party,** which has their names and the relationship with the legal entity. A supplier who never got an order is
   in the list too. The account in Procurement is found by that relationship.

5. **The stock list has one row per item,** over the warehouses that the caller may see. A role that is limited to one warehouse sees the
   stock of that one only. An item that ran out stays in the list; one that never was here is not in it.

6. **Views have one set of routes for all lists,** `/list-views/{list}`. A module declares the views, the columns, and the capabilities of its
   lists, and adds no route. Each module has its own capability for the views of the company.

7. **Each person keeps the columns of a list,** next to the pinned views. They count for the list and for every view that names no columns of
   its own. A column that no longer exists is left out, because it changes no rows.

## Measurement

PostgreSQL 19 beta 3 on one machine, after a vacuum, the authorization included, the middle of five runs: 20,000 customers, 10,000
suppliers, 200,000 invoices, 200,000 journals with 400,000 lines, 20,000 items in two warehouses, and 300,000 movements.

| Question                                   |  Time |
| ------------------------------------------ | ----: |
| A page of customers with what they owe     |  4 ms |
| Customers who are late, counted            | 21 ms |
| A customer by a part of the name           |  4 ms |
| A page of suppliers with what is owed      | 14 ms |
| A page of journals                         |  2 ms |
| Journals on one account                    |  3 ms |
| A journal by its number                    |  6 ms |
| Journals with a word that all of them have | 98 ms |
| A page of stock                            |  3 ms |
| Items with held stock, when hardly any is  | 41 ms |
| A page of movements                        |  3 ms |

They compare questions and promise nothing for many readers at once.

## Alternatives Considered

- **Keep the balance on the customer.** Fast to filter, but a second copy of a fact of Billing that has to follow each payment.
- **Sales reads the invoices.** One join, against ADR-0015, and it would skip the right to read Billing's documents.
- **Views per module, as the bill list had.** Eighteen lists would bring ninety routes that do the same.
- **One row per item and warehouse.** The movements and the balances of a warehouse already show that. The question of the screen is how
  much there is.

## Consequences

- One part on the screen serves eighteen lists, and an agent learns one shape.
- A customer without a legal entity is in no such list. `GET /sales/customers` still has it.
- Customers and suppliers have no number of their own, although a mockup shows one. That needs a decision of its own.
- "Late" for more than 10,000 parties at once cannot be filtered. The aging report answers that.
- Each list has indexes of its own, which slow writing a little.

## Validation

- Two customers of one name appear once each when every page has one row.
- Someone without the right to read Billing's documents sees no amount and cannot filter by one.
- A role for one warehouse sees no item, amount, or movement of another.
- Free stock is what is on hand without what is promised, in inspection, or blocked.
- Every view of Tumaata works on its own list.

## Implementation status

- [x] The ten lists (`SAL-LIST-2`, `SAL-LIST-3`, `PRC-LIST-2`, `BIL-LIST-6`, `BIL-LIST-7`, `ACC-LIST-1`, `INV-LIST-1`, `INV-LIST-2`, `PRD-LIST-1`)
- [x] Views and own columns on all eighteen lists (`BIL-LIST-4`)
- [ ] The application, from January 2027
- [ ] The older routes go when the application no longer reads them
