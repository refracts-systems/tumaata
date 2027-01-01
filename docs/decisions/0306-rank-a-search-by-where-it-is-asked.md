# ADR-0306: Rank a Search by Where It Is Asked

- Status: Accepted
- Implementation: Partial (the mockups)
- Date: 2027-01-01
- Amends: ADR-0167 (Typesense is the default of a self-hosted deployment, not an option), ADR-0201 (decision 7: a spelling mistake is now met)
- Compatible with: ADR-0015, ADR-0164, ADR-0288, ADR-0299, ADR-0300
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/search-architecture.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Search by deployment: [`./0167-select-search-by-deployment-model.md`](./0167-select-search-by-deployment-model.md)
> - Filters of a list: [`./0288-filter-every-list-from-fields-its-owner-declares.md`](./0288-filter-every-list-from-fields-its-owner-declares.md)
> - One search over every list: [`./0300-search-numbers-and-names-by-asking-every-list.md`](./0300-search-numbers-and-names-by-asking-every-list.md)
> - The board to try it: [`PR-3-mencari-dan-memilih`](../design/tumaata/mockups/PR-3-mencari-dan-memilih.dc.html.txt)

## Context

The same word is typed in four places: Ctrl K, the search box of a list, the values of a filter, and a field of a form. Each
asks something else. Someone who types "sinar" while recording a bill wants the supplier whose goods have arrived. In the filter
of the bills, the same person wants the supplier with the most bills.

ADR-0167 chose Typesense for self-hosted deployments and PostgreSQL for Cloudflare Workers, but left Typesense waiting for a measured
need. The owner decided on 1 January 2027 that it comes with a self-hosted deployment. The mockup of the search already promised
spelling mistakes and plain sentences, which ADR-0201 had left out.

## Decision

1. **A search says its place and its purpose,** for example "a supplier, to record a bill, for this legal entity". The screen
   names them and nothing else. A purpose is a name that the owning module declares, so an unknown one is refused.

2. **The owner of the data ranks, and gives the reason for each row.** The screen and the search engine do not know business rules.

   | Place                | Order                                                       |
   | -------------------- | ----------------------------------------------------------- |
   | Ctrl K               | a number that fits, then names, then commands               |
   | Search box of a list | the order of the list, always                               |
   | Value of a filter    | the most rows in this list first, with the count            |
   | Field of a form      | what the purpose makes likely, such as goods not yet billed |

3. **The context changes the order, never the rights.** A row that cannot be chosen here stays visible with the reason. What the
   caller may not read is never named, counted, or hinted at (ADR-0201, decision 8). An agent sends the same request.

4. **Typesense comes with a self-hosted deployment** and answers names in Ctrl K and in the fields of forms. It runs as a service of its
   own, next to PostgreSQL. The server asks it; a browser never does.

5. **On Cloudflare Workers, PostgreSQL answers everything.** Typesense holds its index in memory and needs a server that is always on,
   which this target avoids.

6. **Lists, filters, counts, and numbers come from PostgreSQL on both targets** (ADR-0288, decision 13). A count has to be exact, and a
   new document has to be found at once by its number.

7. **Typesense gives candidates, not answers.** It returns ids. The owner reads them again with the rights of the caller, so a name that
   changed or a right that ended a moment ago does not show.

8. **When Typesense does not answer, the same search goes to PostgreSQL** and the screen says so. No command and no list waits for it.

9. **A spelling mistake is met in both.** Typesense corrects it, and the result says what was corrected and offers the exact word.
   PostgreSQL asks "Maksud Anda …?" with a word that exists in names the caller may read. A number is never corrected.

## Measurement

PostgreSQL 19 beta 3 with 49,000 sample words: for 8 words with a mistake, the nearest word by edit distance was the expected one in
6, in 33 ms for all 8. One made-up word was a word in the sample, and one with two letters exchanged was not found. This was a
trial of one query on made-up words, without rights or many readers.

## Alternatives Considered

- **PostgreSQL alone on both targets.** One path to build, and no copy to keep up to date. The assistant recommended it. The owner prefers the
  better tolerance for mistakes and sentences where a server runs anyway.
- **Typesense on both targets.** The same answers everywhere, but the Workers target would need a server next to it or a paid service.
- **Typesense for lists and filters too.** Counts would be behind the data, and the rights would be written twice.
- **Let the screen sort the results.** Each screen would have its own rules, and an agent none.

## Consequences

- The two targets may order names differently. Numbers, lists, filters, and rights are the same.
- A self-hosted deployment has one more service to run, watch, and rebuild. Its index is rebuilt from PostgreSQL and needs no backup.
- Each purpose is a rule to write and test in the module that owns it.
- Typesense is under GPL-3.0. Whoever redistributes its image reviews that (ADR-0167).

## Validation

- One word gives the order of each place, and two people with other rights never learn of each other's rows.
- A customer renamed a moment ago shows the new name, and a right taken away hides the row, before the index has followed.
- With Typesense stopped, numbers and names are still found.
- "sinr" finds "Sinar Jaya" on both targets, in one step or after one question.

## Implementation status

- [x] The mockups `PR-3-mencari-dan-memilih` (one word, four places) and `E5-cari`
- [ ] Places and purposes in the contracts, with the first: a supplier for a bill, and a product for an order
- [ ] "Maksud Anda …?" in PostgreSQL
- [ ] Typesense in the self-hosted profile: filling, following, rebuilding, and falling back
- [ ] PostgreSQL 19 through Hyperdrive, which lists versions up to 18 (ADR-0167)
- [ ] The application
