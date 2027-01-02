# ADR-0316: Let an Outside Application Act for a Person Who Agreed

- Status: Accepted
- Implementation: Partial (the server; the screens follow from January 2027)
- Date: 2027-01-02
- Amends: ADR-0311 (decision 1: an approval can set limits; decision 2: a token can name a person; decision 8: a manifest can ask for scopes for people)
- Compatible with: ADR-0027, ADR-0187, ADR-0199, ADR-0225, ADR-0240, ADR-0245, ADR-0277, ADR-0312, ADR-0315
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/identity-and-principals.md`, `docs/architecture/authorization.md`, `docs/architecture/api.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - How an application signs in: [`./0311-let-an-outside-application-sign-in-with-its-own-key.md`](./0311-let-an-outside-application-sign-in-with-its-own-key.md)
> - Uses of emergency access: [`./0245-ask-for-emergency-access-and-keep-what-was-done.md`](./0245-ask-for-emergency-access-and-keep-what-was-done.md)

## Context

A mail client shows the orders of the customer who wrote. With rights of its own it would show every order to everybody who
has the mail client, also to who may not see them in tumaata. It has to ask as the person in front of it.

An application also runs without anybody watching. One with a mistake can send requests without end, or make ten thousand orders in a night
with a right that an administrator gave for ten a day.

## Decision

1. **A token can name a person.** The application signs the same token as before, with the account of the person as `sub`. There is no token to
   store, to refresh, or to leak, because the consent is kept in tumaata and read at each request.

2. **It may do only what both may do.** The scopes that an administrator approved for people, those the person agreed to, and the grants that the
   person has now have to hold together, in the same legal entity. When one of them ends, the next request is refused. Emergency access of the person
   never counts.

3. **Scopes for people are a part of their own in the manifest,** `forPeople`. An application can have none of its own. What it may do for a
   person, it may not do in its own name.

4. **The person agrees, and an administrator cannot do it for them.** Agreeing needs a fresh sign-in where step-up is on, and names the scopes
   that the person saw. A new version that asks for more gets nothing more until they agree again. Ending needs no fresh sign-in. Who
   leaves the tenant and comes back agrees again.

5. **Only endpoints that are marked take such a token,** with `.annotate(ForPeople, true)`. Many endpoints answer with what is somebody's own,
   without a capability: their access requests, their display name. None of these is marked, and a new endpoint is closed until somebody
   marks it. What a person sees only because it is their own, such as their ticket in the search, is left out for an application.

6. **Records name the person, and a log names the application.** Each request with which an application changes something is kept, with the
   capability, the address, and the person, if any. An administrator reads all of it, and a person what was done for them.

7. **An administrator can limit each capability:** a number of requests a day that change something, a last day, or both. The limit is for the
   application, so what it does in its own name and for everybody counts together. One request counts once, and one that is
   rolled back does not count. The day is that of UTC.

8. **Every application has the same limit on its speed:** 600 requests a minute, and 100 at once after it was quiet. More is answered with
   `429` and `Retry-After`. One row in PostgreSQL for each application decides, so several API servers count together and no other
   store is needed.

## Alternatives Considered

- **OAuth 2.0 with authorization code and refresh tokens:** rejected for now. It needs an authorization server, which tumaata is not, and long-lived
  tokens that live with every maker. What it protects against, an application that acts for a person who did not agree, is checked here at
  each request.
- **Token exchange** ([RFC 8693](https://www.rfc-editor.org/rfc/rfc8693)): rejected. It would hand out a second token for what the first one proves already. Its
  terms fit: the person is the subject and the application is the actor.
- **The token of the person, passed on by the mail client:** rejected. The application would then have every right of the person, and no record would
  show that it was there.
- **Consent by the administrator for everybody:** rejected. It is the usual way in which an application comes to read what people never knew of.
- **A limit on the value of an order:** left out. An application cannot confirm, post, or pay, so a person looks at every amount before
  it counts. It comes back when an application may do more.
- **Counting requests in the memory of the API:** rejected. Each server would count for itself.

## Consequences

- Each request of an application writes one small row, which PostgreSQL updates in place.
- With a limit for each day, the changes of one application wait for each other. Without one they do not.
- An application can act for a person at any time, also when they are not there. The person sees on which day it last did.
- An extension that shows somebody what is their own has to leave it out when the principal has an `applicationId`.
- An application learns the name and the e-mail address of who agreed, to find them among its own users.

## Implementation status

Compared with the code on 2027-01-02.

- [x] The server (decisions 1 to 8)
- [ ] The screens: agreeing and ending, the limits in the approval, and what an application did

## Validation

- `framework/modules/authorization/tests/application-people.postgres.test.ts` covers the rights of both, legal entities, emergency access, a changed version, a
  suspended and a closed account, the limits, and the speed.
- `tests/chains/application-people-http.postgres.test.ts` calls every marked endpoint for a person without the scope and expects a refusal, so an
  endpoint that checks no capability fails the test.
- `tests/chains/extension-objects.postgres.test.ts` covers what is only somebody's own.
