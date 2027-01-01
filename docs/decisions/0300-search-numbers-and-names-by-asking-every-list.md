# ADR-0300: Search Numbers and Names by Asking Every List

- Status: Accepted
- Implementation: Partial (the server; the application follows from January 2027)
- Date: 2027-01-01
- Amends: None
- Compatible with: ADR-0015, ADR-0027, ADR-0167, ADR-0201, ADR-0288, ADR-0299
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0314 (the sources of extensions are asked too)
- Changes: `docs/architecture/search-architecture.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Search: [`../architecture/search-architecture.md`](../architecture/search-architecture.md)
> - How names are searched: [`./0201-version-targets-and-recheck-before-sending.md`](./0201-version-targets-and-recheck-before-sending.md)
> - The lists: [`./0299-list-parties-ledgers-and-stock-like-documents.md`](./0299-list-parties-ledgers-and-stock-like-documents.md)

## Context

Ctrl K is where a person starts anything. The mockup finds a document by its number and a customer by a name in one box. The server had two
separate answers: an exact number over all owners (`GET /documents/lookup`), and a search box in each list.

The search architecture foresees a projection for a search across domains: a copy of names and numbers, filled from events. Such a copy lags
behind, has to be rebuilt after a change, and must repeat who may see what.

Since ADR-0299 every list already finds its rows by the start of their words, through an index, and with the rights of the caller.

## Decision

1. **One question asks every list of the legal entity:** `GET /documents/search`. It has customers, suppliers, products, the documents of
   selling and buying, payments, journals, and the serials of units (since 1 January 2027).
2. **Each list gives at most five results and says whether there are more.** The rest is in the list itself, with the same words.
   The lists stay apart. There is no common ranking, because a customer and an invoice cannot be compared.
3. **Every list checks its own rights.** One that the caller may not read is left out. Only a caller who may read none is refused.
4. **A document with exactly that number is added when no list found it,** from every legal entity the caller may read. This finds short numbers,
   which have no word of three letters, and documents of another company.
   A serial is found by any part of it, as it can still be read on a torn label, and is never corrected (`INV-TRK-13`). This needs a
   trigram index (`pg_trgm`), since a word index finds only the start of a word.
5. **It copies nothing and has no index of its own.** A new document is found at once.
6. **A projection stays possible** when the measurement below no longer holds, or when texts of attachments are searched. It would
   answer the same contract.

## Measurement

With the data of ADR-0299, 16 lists, and four questions at a time, after a vacuum: a number took 26 ms, a name 18 ms, and "2026", which is in
nearly every number, 116 ms.

With 1,000,000 serials of two tenants the trigram index has 22 MB. A part of four digits took 3 ms, one of six digits 0.6 ms, and
one that 120,000 units share 2 ms, because only 200 of them are compared; sorting all of them took 206 ms.

## Alternatives Considered

- **A projection now.** The architecture for the largest deployments. Here it would add a lag and a second place that decides who
  sees what, to save a few milliseconds.
- **One query over all tables.** Against ADR-0015.
- **Guess spelling mistakes.** ADR-0201 left this out on purpose.

## Consequences

- One question makes about forty small queries. The screen waits until a person stops typing.
- A document is found by its number, not by the name of its customer. That path is the customer first.
- Texts of attachments and recent searches are not covered.

## Validation

- A name finds the supplier and the product with it, each in its own group.
- Someone who may not read products finds none, and is not told that there are some.
- A document of another legal entity is found by its whole number only.

## Implementation status

- [x] The question over 16 lists (`erp/modules/documents/src/search.ts`)
- [x] Serials by a part of them (`erp/modules/inventory/src/find-serials.ts`)
- [ ] The palette in the application, from January 2027
- [ ] Text of attachments
