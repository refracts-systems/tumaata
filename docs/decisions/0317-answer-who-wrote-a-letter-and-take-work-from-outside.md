# ADR-0317: Answer Who Wrote a Letter, and Take Work from Outside

- Status: Accepted
- Implementation: Implemented
- Date: 2027-01-02
- Amends: ADR-0310 (an extension declares what it offers to outside applications), ADR-0311 (decision 5: the list in the core is no longer the only place)
- Compatible with: ADR-0132, ADR-0187, ADR-0313, ADR-0314, ADR-0315, ADR-0316
- Supersedes: None
- Superseded by: None
- Changes: `extensions/README.md`, `extensions/helpdesk/RULES.md`, `docs/architecture/authorization.md`, `docs/architecture/integration-architecture.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - What an extension declares: [`./0310-let-an-extension-declare-its-capabilities-roles-and-situations.md`](./0310-let-an-extension-declare-its-capabilities-roles-and-situations.md)
> - What an application can be given: [`./0311-let-an-outside-application-sign-in-with-its-own-key.md`](./0311-let-an-outside-application-sign-in-with-its-own-key.md)
> - An application that acts for a person: [`./0316-let-an-outside-application-act-for-a-person-who-agreed.md`](./0316-let-an-outside-application-act-for-a-person-who-agreed.md)

## Context

A mail client shows a letter and wants to show beside it what the company knows of the sender. All it has is an address. Parties were
found by name only, and the address of a customer and that of a contact person are kept by two modules.

The letter is often a complaint, and somebody should work on it. The helpdesk is an extension. The list of what applications may change is in the
core, which names no extension, so no application could make a ticket.

## Decision

1. **One question answers who an address belongs to.** `GET /documents/correspondents` gives the contact persons with exactly this address, and the
   customers that have it themselves or through such a contact, each with its legal entity. Party and Sales each answer with their own data and their
   own check of rights.

2. **It says what it may not tell.** A caller without one of both rights gets the other half, and the name of what was left out, because an empty list
   would read as "unknown". A caller without both is refused.

3. **Only the whole address counts.** Nothing is guessed from the part behind the `@`: a company shares it with its branches, and everybody shares
   that of a public mail service.

4. **An extension declares in its manifest what it offers to applications,** as `applicationChanges`. `gen` writes it into the core, as it does with
   capabilities. The rule stays that of ADR-0311: it records something from outside, or makes what a person still works on. An administrator still
   approves it for each application.

5. **The helpdesk offers one: making a ticket.** Assigning, answering, and solving stay with people.

6. **One letter gives one ticket.** The application sends its own name for the letter as `sourceReference`, such as the `Message-ID`. The same one
   again gets the first ticket, so a request that is repeated after a lost answer makes no second one. The ticket keeps which application
   made it. A colleague who has the same letter and may not read that ticket learns that there is one, and nothing else.

## Alternatives Considered

- **A general place to ask for work, which extensions fill:** left out. Only the helpdesk would use it, and an application would still have to know
  the fields of a ticket. It can come when a second kind of work is asked for from outside.
- **Put `helpdesk.ticket.create` into the list of the core:** rejected. It would name an extension that a build may not have, and every later
  extension would need a change in the core.
- **Offer every capability of an extension:** rejected. An extension can also pay or approve.
- **An `email` filter on the list of parties:** rejected. It would miss the address that Sales keeps, and the mail client would ask three times for
  each letter.
- **Keep the letter in tumaata:** rejected. It stays in the mailbox, where its own rules say who may read it. A ticket holds what the person wrote
  into it.

## Consequences

- A mail client can show orders, open invoices, and tickets of the sender with one question before the ones that it has now.
- Somebody with the right to read parties can test whether an address is known. They can read the contacts of every party already.
- The address stands in the query of a `GET`, so a proxy that logs whole addresses of requests keeps it.
- An extension that offers something too strong is stopped only by who reviews the extension and by the administrator.
- A shared mailbox without a person in front of it makes tickets whose requester is the application. Questions to the requester are then answered
  through the mailbox.

## Validation

- `tests/chains/letters.postgres.test.ts` covers both halves of the answer, rights in one legal entity, two requests at the same moment, a
  repeated one, a colleague without the right, a person without an application, and two applications with the same letter.
- `tests/chains/application-people-http.postgres.test.ts` calls both endpoints for a person without the scope and expects a refusal.
- `framework/modules/module/tests/manifest.test.ts` refuses a manifest that offers a capability it does not declare.
