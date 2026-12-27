# ADR-0242: Copy the Sign-In History into tumaata

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-27
- Compatible with: ADR-0169, ADR-0199, ADR-0202, ADR-0241
- Supersedes: None
- Amended by: ADR-0244 (it reads every two seconds, and its key locks and opens accounts)
- Superseded by: None
- Changes: `docs/architecture/authorization.md`, `docs/operations/authentication.md`, `docs/operations/secrets.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Sign-in rules: [`./0241-let-administrators-set-the-sign-in-rules.md`](./0241-let-administrators-set-the-sign-in-rules.md)
> - Every secret and what it may do: [`../operations/secrets.md`](../operations/secrets.md)
> - Mockups: `E18-keamanan-login` in [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

tumaata sees a sign-in only when a valid token arrives. The failures stay at the provider, where nobody at the
customer looks. ZITADEL offers two ways to get them:

- **It calls tumaata.** Its Actions refuse addresses in a private network unless that protection is opened for the
  whole instance, and an event is lost when tumaata is down for long.
- **tumaata asks.** The event search needs `events.read`. That permission covers every event, and the event of a
  changed password holds its bcrypt hash. It cannot be limited to some kinds.

## Decision

1. **A process of its own asks once a minute.** `sign-in-history` alone has the key with `events.read`. It serves no
   requests. The API does not get the key, so taking over the API does not give the password hashes.
2. **It copies five kinds of events:** signed in to tumaata, wrong password, wrong second factor, locked, and unlocked.
   It keeps the person, the kind, and the time. ZITADEL gives no network address with a failure, so there is none.
3. **Each tenant gets its own copy** for the people who are active members at that moment. Somebody that tumaata does
   not know is not recorded.
4. **An event is copied once.** Each pass reads the last five minutes again, and the provider's own name for the event
   keeps it from being written twice. After an outage the process goes on where it stopped.
5. **It is kept 90 days** and then removed.
6. **`GET /sign-ins` needs `authorization.sign_in_history.read`.** It can be limited to a person or a kind.
7. **Twenty failures within ten minutes open a situation** for whoever has that capability. It is `high` and ends by
   itself a day after them. An account locks after ten, so twenty means more than one account.

## Alternatives

- **The API reads ZITADEL for each request.** No copy, but the API then holds the key to the hashes.
- **A database user that reads ZITADEL's tables.** Narrower with a view, but it depends on tables that ZITADEL changes
  without notice.
- **A log collector.** Good for an operator, but a customer's administrator does not see it.

## Consequences

- Names that do not exist at the provider make no event. An attack on made-up names is not seen here.
- With the customer's own provider the list is empty. Microsoft Entra ID and Okta show their own history.
- The situation needs the situations worker, and its service account needs the read capability.
- When the process stops, the list grows no more and nothing in tumaata says so. Watch the process like the others.

## Validation

- `tests/chains/sign-in-history.postgres.test.ts`: what is copied and what is not, repeated passes, an outage, the
  twentieth failure, the end of the situation, the 90 days, and a second page.
- On the entry profile with ZITADEL 4.23.2: sign-ins, wrong passwords, a lock, and an unlock were copied, and the same
  key could not list users.

## Implementation status

- [x] The copy, the list in the API, and the situation
- [ ] The screen
