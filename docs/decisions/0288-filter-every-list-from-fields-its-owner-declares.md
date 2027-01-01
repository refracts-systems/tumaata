# ADR-0288: Filter Every List From Fields Its Owner Declares

- Status: Accepted
- Implementation: Partial (eighteen lists with saved views on the server; the application follows from January 2027)
- Date: 2026-12-31
- Amends: ADR-0176 (decision 12: which custom fields filter a list, and how)
- Compatible with: ADR-0027, ADR-0109, ADR-0144, ADR-0161, ADR-0167, ADR-0252, ADR-0284
- Supersedes: None
- Superseded by: None
- Amended by: [ADR-0299](./0299-list-parties-ledgers-and-stock-like-documents.md) (one set of routes for the views, and columns that one person keeps)
- Changes: `docs/architecture/design-system.md`, `docs/architecture/plugin-architecture.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Custom fields: [`./0176-let-custom-fields-reference-released-documents.md`](./0176-let-custom-fields-reference-released-documents.md)
> - Pages and their addresses: [`./0252-leave-open-pages-to-browser-tabs.md`](./0252-leave-open-pages-to-browser-tabs.md)
> - Search: [`../architecture/search-architecture.md`](../architecture/search-architecture.md)
> - The board that explains the part: [`PR-9-menyaring`](../design/tumaata/mockups/PR-9-menyaring.dc.html.txt)
> - The drawn part: [`../design/tumaata/mockups/saringan-tumaata.js.txt`](../design/tumaata/mockups/saringan-tumaata.js.txt)

## Context

Every list in the mockups had its own filter: a row of buttons, a select, or both, each drawn for that screen. A row of
buttons mixes three things. "Overdue" is a saved question, "supplier" is a field, and "compact" is a way of reading. One
question can be chosen at a time, a new one needs a new button, and a company cannot add its own.

The server has the same shape. The contracts have 83 list inputs with parameters fixed in code: the sales order list, for
example, takes a customer, a quotation, and a status. A custom field filters only the customer and product lists, and only by
an exact value (ADR-0176).

Other products separate the parts. Odoo has filters, grouping, and saved favorites in one search bar. Business Central and
Dynamics 365 Finance save views with a name and publish them to a role. SAP Fiori has a filter bar with saved variants. Web
shops show the number of results beside every value and let a buyer choose several values of one field, which tests with
shoppers support.

## Decision

1. **A list has three separate controls.**
   - _Tampilan_ is a named set of conditions and columns.
   - _Saring_ adds one condition: a field, an operator, and a value.
   - _Tabel_ sets the columns and the row height. It never changes which rows show.

   A list with only one view leaves the row of views out.

2. **"Or" is inside a field, "and" is between fields.** A choice field takes several values, and every condition must hold.
   There are no groups and no "or" across fields. That can be added later without changing a saved view.

3. **The kind of a field fixes its operators.**

   | Kind         | Operators                                           |
   | ------------ | --------------------------------------------------- |
   | Choice       | is one of, is not                                   |
   | Money        | above, below, between; always in one named currency |
   | Number       | above, below, between                               |
   | Date         | is past, in the next n days, before, after, between |
   | May be empty | has a value, is empty                               |

   Text has no operator. The search box of the list reads the text that the owner names. Amounts in two currencies are never
   compared.

4. **The owning module declares its filterable fields**: a key, a kind, where the values come from, and the capability that reads
   the field. The screen, the address of the page, and an agent use that one declaration. The server refuses an unknown field or
   operator and names what is allowed.

5. **A field a person may not read cannot be filtered, counted, or saved in a view of theirs.** Otherwise the number of rows
   above an amount would give the amount away. Counts cover only rows the reader may see.

6. **A view belongs to Tumaata, to the company, or to one person.** Built-in views are part of the owner's declaration. Someone
   who may change the company's settings can save a view for everybody or for a role. Anyone can save their own. A view grants no
   right: two people may see different rows in the same one.

7. **A view keeps conditions and columns, and nothing else.** A relative date stays relative, in the time zone of the company. The
   words in the search box are not kept. A changed view says "diubah" and offers "Simpan tampilan" and "Kembalikan"; it never
   saves itself.

8. **At most four views are pinned above a list, with their counts.** Each person chooses their own; until then the first four of
   Tumaata stand there. The rest are in the menu, without counts.

9. **A condition that no longer works stops the view.** When a field is gone or the reader may not see it, the view names the
   condition and shows no rows until it is removed. Leaving it out silently would show more rows than the name promises.

10. **The address of the page holds the view and the conditions**, as ADR-0252 asks. A link opens the same question for someone
    else, with that person's rights.

11. **Custom fields are in the same list of fields**, below the owner's, and so are the fields of an extension. This changes
    decision 12 of ADR-0176:
    - number and date fields can be filtered as well, by the operators above, with an index of their own;
    - "is not" and "is empty" work, because the custom-fields service answers with ids to keep or ids to leave out;
    - text stays out, and owners still never join the custom-fields schema;
    - an answer stays limited to 1,000 ids, and a longer one asks for another condition of that kind.

12. **A field need not be a column, and may be inside the document.**
    - A hidden column still filters, and its condition stays visible above the list.
    - An owner may declare fields of its lines, such as item, quantity, and account. They stand under "Isi dokumen".
    - Conditions on lines hold for one and the same line. "Cement" and "above 100" find a line with more than 100 of cement, not a
      bill with five bags of cement and 200 nails.
    - "Does not contain" is about the whole document: no line has that value.
    - The row names the line that matched, for example "Semen, 120 sak", because no column shows it.
    - A fact of another module is a field only when the owner of the list keeps it. A list never reads another module's tables.

13. **The cost of a list is bounded by its contract.**
    - An owner offers a field only when an index serves it or the list is small by nature.
    - Counts per value are read for the one field that is open, not for all. A field with thousands of values, such as an item,
      shows counts only for the values that a search suggests.
    - A total stops at "1.000+". The exact number is read when someone asks for it.
    - The next page continues after the last row. There is no page number and no offset.
    - PostgreSQL answers all of it. No search engine is added for lists.

14. **Lists change one at a time.** A list keeps its present parameters until its owner declares its fields. Bills come first,
    because that list has the most rows and the most questions.

## Measurement

PostgreSQL 19 beta 3 with one million sample bills, 700,000 of them of one tenant, one reader, and a warm cache:

| Query                                         |     Time |
| --------------------------------------------- | -------: |
| 50 rows by status and due date, with an index |   0.1 ms |
| Four conditions joined by "and", few matches  |    24 ms |
| "Or" across fields, few matches               |   138 ms |
| Count of one pinned view                      |     2 ms |
| Exact total of the tenant                     |    26 ms |
| Total that stops at 1,000                     |   0.2 ms |
| Counts per value of one field                 | 14–62 ms |
| Counts per value of three fields              |   365 ms |
| Page at offset 100,000                        |   114 ms |
| The same depth, continuing after the last row |   0.3 ms |

Fields of lines, with four million lines, an index on tenant, item, and quantity, and a status condition where it says so:

| Query                                                    |         Time |
| -------------------------------------------------------- | -----------: |
| 50 bills by status with more than 100 of one item        |     0.1–9 ms |
| The same without a status, with an index on the due date |    0.1–22 ms |
| The same without that index                              | up to 196 ms |
| Total that stops at 1,000                                |    0.1–11 ms |
| Bills by status that do not contain an item              |       0.2 ms |
| A quantity that no line has, without an item             |        34 ms |
| Counts for the 20 items that a search suggests           |        22 ms |
| Counts for all items                                     |       604 ms |

The range is from an item on 43 lines to one on 82,000. In this sample, of the bills with a middling item and any line above 100,
31 percent did not have both on one line. That is what decision 12 avoids.

The code of the bill list itself, with 400,000 bills and 1.2 million lines and the authorization included, answered every
question that was tried in 2 to 60 ms: a page in 2 to 22 ms, a count in 1 to 37 ms, the search box in 40 ms, and the counts of
20 products in 59 ms.

The shared implementation, with 200,000 orders and 400,000 lines, answered a page in 3 to 20 ms, a count in 2 to 22 ms, and a
search for one number in 11 ms. A search reads the index of the words and then sorts; when it followed the order of the list,
the same search took 650 ms. Words that nearly every document has, such as the year in its number, take 270 ms.

These numbers compare shapes of queries. They are not a promise for many readers at once or for a cold cache.

## Alternatives Considered

- **Keep a row of buttons per screen.** Quick to draw, but each question is code, and two cannot be combined.
- **A panel of all fields beside the list, as web shops have.** Good for a few fields and a buyer who explores. An ERP list has
  twenty fields and a reader who knows the question, and counts for all fields are the slowest query measured.
- **Free "or" and nested groups, as Odoo has.** More can be asked, but few people read such a condition correctly, and it is the
  shape an index serves worst.
- **A query language in the search box, as Business Central has.** Fast for those who know it, invisible to the others.
- **A search engine for lists.** Another copy that lags behind and has to repeat the authorization.
- **One general endpoint for every list.** It would need the tables of all modules, against ADR-0015.

## Consequences

### Positive

- A question, a field, and a layout change separately. A new field appears in the screen, the address, and for an agent at once.
- A company makes its own views without code.

### Negative

- Each owner has to declare its fields and add indexes, and every index slows writing a little.
- "Or" across two fields needs two views for now.
- A view with a condition that stopped working is empty until someone repairs it.
- A custom field with many matches still meets the limit of 1,000 ids.

## Validation

- A field without its capability is absent from the declaration that person gets, and a request that names it is refused.
- A condition the declaration does not have is refused with the names of what is allowed.
- A view that names a removed field shows that condition and no rows.
- Two currencies never match one money condition.
- Two conditions on lines never match through two different lines, and the row names the line that matched.
- The query plan of every pinned view uses an index, on a tenant with many rows.

## Implementation status

- [x] The part and its use in the lists of the mockups: E8, E11, E14, E18, E21, E22, E24, E28, L2, L3, L6, L7, and L8
- [x] The declaration, with the bill list as the first owner (`framework/modules/list-filters`, `BIL-LIST-1`)
- [x] Orders, quotations, deliveries, purchase orders, receipts, customer invoices, and payments (`SAL-LIST-1`, `PRC-LIST-1`,
      `BIL-LIST-5`, `SET-LIST-1`). They and the bill list share one implementation (`documentList`); an owner declares its
      fields, its lines, and what a row shows
- [x] Saved views for those seven, and the remaining lists: customers, suppliers, products, journals, credit notes, returns,
      and stock ([ADR-0299](./0299-list-parties-ledgers-and-stock-like-documents.md))
- [ ] Custom fields for the documents that have none yet; customers, products, and supplier bills have them, and their lists
      filter by them
- [ ] The older list routes, such as `GET /sales/orders`, go when the application reads the new ones, such as
      `GET /sales/order-list`
- [x] Saved views of Tumaata, the company, and one person, and the pins (`framework/modules/list-views`, `BIL-LIST-4`)
- [x] Fields of lines, with the line that matched (`BIL-LIST-2`)
- [x] Number and date custom fields, "is not", and "is empty", for the bill list (`BIL-LIST-3`)
- [x] The due date of a supplier bill, which Billing keeps since [ADR-0289](./0289-keep-the-due-date-of-a-supplier-bill.md)
- [ ] A field with a capability of its own: every field of the bill list is read with the list
- [ ] The part in the application, from January 2027

## Sources

Read on 2026-12-31.

- Odoo, [search, filter, and group records](https://www.odoo.com/documentation/20.0/applications/essentials/search.html).
- Microsoft, [views in Business Central](https://learn.microsoft.com/dynamics365/business-central/ui-views),
  [filters in Business Central](https://learn.microsoft.com/dynamics365/business-central/ui-enter-criteria-filters), and
  [saved views in finance and operations](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/get-started/saved-views).
- SAP, [filter bar](https://www.sap.com/design-system/fiori-design-web/v1-71/ui-elements/filter-bar/usage).
- Baymard Institute, [several values of one filter](https://baymard.com/research-articles/allow-applying-of-multiple-filter-values)
  and [showing the filters in use](https://baymard.com/blog/how-to-design-applied-filters).
