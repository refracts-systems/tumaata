# ADR-0314: Let an Extension Show Its Things in the Search and Beside Documents

- Status: Accepted
- Implementation: Partial (the server; the application follows from January 2027)
- Date: 2027-01-01
- Amends: ADR-0107 (what a chain says), ADR-0300 (decision 1: which lists are asked)
- Compatible with: ADR-0015, ADR-0027, ADR-0134, ADR-0202, ADR-0309, ADR-0313
- Supersedes: None
- Amended by: ADR-0315 (a thing can come from an outside application, and then says so)
- Superseded by: None
- Changes: `docs/architecture/search-architecture.md`, `extensions/README.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - One name for each kind of thing: [`./0313-give-every-kind-of-thing-one-name-that-its-owner-declares.md`](./0313-give-every-kind-of-thing-one-name-that-its-owner-declares.md)
> - How an extension is installed: [`./0309-install-an-extension-by-its-folder.md`](./0309-install-an-extension-by-its-folder.md)
> - The search: [`./0300-search-numbers-and-names-by-asking-every-list.md`](./0300-search-numbers-and-names-by-asking-every-list.md)

## Context

ADR-0313 gave every kind of thing one name, and the parts that show things still knew only those of the core. The search asked sixteen lists
written in the code, a chain held eleven types of documents, and a list of work answered "unsupported" for a ticket, an inspection, or a
decision. So a ticket about an order was invisible on that order, and an extension could not change that without a change in the core.

Situations solved the same question: each owner contributes a source, and the core asks whoever is installed (ADR-0202, ADR-0309).

## Decision

1. **An extension contributes a source for a kind of thing** with `contributeObjects`, under the name of its manifest. A source answers up to
   three questions, and only the first is required:
   - `find`: the ones with these ids, for a list of work, an approval, or a situation;
   - `search`: the ones with these words in one legal entity, for the search;
   - `about`: the ones that point at these documents, for the chain.

2. **The owner checks the rights in every answer.** It leaves out what the caller may not see, or refuses. The core shows a refusal as
   "denied" for a reference and leaves the kind out of the search and the chain, so nobody learns that there is something.

3. **A chain keeps its documents and gets a list beside them.** `related` has at most twenty of each kind, the newest first, and
   `moreRelated` says that there are more. They are no stage of a chain: a ticket is neither before nor after an invoice.

4. **The core answers for its own types,** whatever an extension says.

5. **Something secret has no source.** A restricted note of Governance is known only to the people on its list (ADR-0134), so it is no kind of
   thing, and no search finds it.

6. **`GET /documents/object-types` lists every kind** with its words and the right that reads it, for an application and for a screen.

7. **An index of an extension may call `system.search_vector`,** and nothing else of the core. The search compares words as that function
   splits them, so an index without it would never be used. Changing the function means building such indexes again, as for those of the core.

## Alternatives Considered

- **Read the tables of each kind from a description in the manifest.** The core would read tables that it does not own and would repeat who may
  see what. A ticket shows why that fails: a requester sees their own without any right.
- **One table of things and links, filled from events.** It lags behind and needs a repair after each mistake. It stays possible behind the same
  questions, as ADR-0300 says for the search.
- **Extend the sixteen lists to extensions.** A list has filters, saved views, and pages. An extension may want to be found without them.

## Consequences

- Helpdesk, Quality, and Governance depend on Documents.
- Every installed source adds a query to a search and to a chain. Each has an index for it.
- A return of a customer is in the search and not in the chain, because Sales lies under Documents and cannot contribute.
- An outside application cannot contribute yet. What it may add is a separate decision.

## Validation

- `tests/chains/extension-objects.postgres.test.ts`: a ticket and an inspection beside an order, for an administrator, for an agent of one
  legal entity, for a seller without the right, and for a person without any; a decision and a recall in the search, and no restricted note;
  the same by reference, and from another tenant.
- `erp/modules/documents/tests/references.postgres.test.ts`: without the extension its type is "unsupported", and the rest still answers.

## Implementation status

- [x] Sources, references, search, and chain (`erp/modules/documents/src/objects.ts`)
- [x] Tickets, service agreements, inspections, releases, recalls, and decisions
- [ ] The application shows them, from January 2027
