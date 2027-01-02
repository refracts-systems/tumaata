# ADR-0315: Let an Outside Application Report About a Document

- Status: Accepted
- Implementation: Partial (the server; the application follows from January 2027)
- Date: 2027-01-02
- Amends: ADR-0311 (decision 8: a manifest can name kinds of reports), ADR-0314 (a thing can come from an outside application)
- Compatible with: ADR-0015, ADR-0027, ADR-0129, ADR-0187, ADR-0202, ADR-0310, ADR-0312, ADR-0313
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/integration-architecture.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - How an application signs in: [`./0311-let-an-outside-application-sign-in-with-its-own-key.md`](./0311-let-an-outside-application-sign-in-with-its-own-key.md)
> - What it is told: [`./0312-tell-outside-applications-of-events-with-signed-deliveries.md`](./0312-tell-outside-applications-of-events-with-signed-deliveries.md)
> - Things beside documents: [`./0314-let-an-extension-show-its-things-in-the-search-and-beside-documents.md`](./0314-let-an-extension-show-its-things-in-the-search-and-beside-documents.md)

## Context

An application hears of a delivery and makes a receipt for it, and nobody in tumaata sees that. When the parcel is held, somebody has to
look into the screen of the courier to find out. An extension can show its things beside a document and open situations, but it is code in the
build. An application runs elsewhere, may be slow or gone, and is trusted with no more than an administrator approved.

## Decision

1. **There is one concept: a report.** An application says what it knows about one document: its own number, a state in a few words, a link, and
   whether somebody has to look. A receipt and a parcel that is held are the same report at two moments, so a thing beside a
   document and a situation need no two interfaces.

2. **The application keeps its data, and tumaata keeps the last report.** People read it here, and change it there. A report is no event of
   the business: nothing is posted, moved, or confirmed because of one.

3. **The manifest declares each kind** with its words in every language, the types of documents it can be about, and the flow whose owner
   answers. An administrator sees this before they approve it. A kind about a document needs the right to read that document.

4. **The whole report is sent each time, under the application's own number.** The same one sent twice changes nothing. `asOf` says when
   it was true, so an older one that arrives late changes nothing either, also after the report was withdrawn. What a report is about never
   changes.

5. **Who sees a report must be able to read what it is about,** in the same legal entity, and hold `application_reports.report.read`. Without the
   first half, a report about an invoice would tell of that invoice to somebody who may not know it.

6. **Every screen can say that it comes from outside.** A thing carries its `origin`: the name of the application, its word for the kind, and the
   link. The link leads only to the server that the manifest names in `opensAt`, and is checked again when it is shown.

7. **All reports that ask for somebody are one type of situation,** `application_report`. Severity comes from the report and the flow from the
   manifest. How long it may wait, who is told next, and who follows stay with tumaata (ADR-0129), so an application cannot call
   the director. At most 500 reports of one application ask at the same time.

8. **Removal ends the work, and keeps the record.** The key stops at once, and the next detection resolves the situations. The last report stays
   beside its document, without a link and marked as `removed`: a receipt number matters after the courier was changed. Installing the application again
   starts anew.

9. **Only an application reports.** A person who holds the right to record is refused, so nobody can write in the name of a courier.

## Alternatives Considered

- **One interface for links and another for situations.** An application would keep two states in step, and a held parcel without a receipt
  would have nothing to point at.
- **A type of situation for each kind of an application.** Types are a closed list that the database, the words, and the detectors know. A
  manifest would change all three while the system runs. Following one kind of an application only is what this gives up for now.
- **Ask the application when a screen opens.** Each document would wait for servers of others, and the search could not ask them.
- **Let the application write into the document.** It would mix what the company decided with what somebody else says.
- **Reports about anything.** A ticket or a supplier has no list beside it yet. Another type can be added to the list when a screen shows it.

## Consequences

- A courier, a payment provider, or a marketplace needs no code in tumaata to show its state and to ask for help.
- A situation appears and ends with the next detection, within five minutes of the report.
- The state is text in the language of the application. tumaata cannot filter by it.
- A report of an application that fell silent stays as it was. Its `date` shows how old it is. A warning for silence is a later step.
- Reading a document asks Authorization for a few more rights, only in a tenant that has an application with reports.

## Validation

- `tests/chains/application-reports.postgres.test.ts` runs an example courier from its manifest to its removal: shown, found, repeated, late,
  withdrawn, and refused, also for another legal entity, another tenant, and a person.
- `tests/chains/applications-http.postgres.test.ts` sends reports over HTTP with the key of the application.
