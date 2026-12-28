# ADR-0244: Choose Who Needs a Second Factor, and Pause Accounts

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-27
- Compatible with: ADR-0169, ADR-0202, ADR-0239, ADR-0240
- Amends: ADR-0241 (decisions 1, 2, and 4), ADR-0242 (decision 1), ADR-0243 (decision 4)
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/identity-and-principals.md`, `docs/architecture/authorization.md`,
  `docs/operations/authentication.md`, `docs/operations/secrets.md`, `deploy/entry/README.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Sign-in rules: [`./0241-let-administrators-set-the-sign-in-rules.md`](./0241-let-administrators-set-the-sign-in-rules.md)
> - Sign-in history: [`./0242-copy-the-sign-in-history.md`](./0242-copy-the-sign-in-history.md)
> - Security notices: [`./0243-watch-the-sign-in-system-and-its-secrets.md`](./0243-watch-the-sign-in-system-and-its-secrets.md)
> - Mockups: `E18-keamanan-login` in [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

The owner compared the sign-in rules with those of SAP, Odoo, and Dynamics 365, and decided:

- An administrator turns the second factor on and off, for example per group or per network.
- Ten failed attempts pause an account for a minute, and each later pause is longer. At 35 it stays locked until
  somebody opens it.
- Serious security notices are told the same day, and the others once a month.

ZITADEL 4.23.2 has none of this. It asks a second factor of everybody or nobody, and a locked account stays locked. Its
sign-in pages offer the second factor to somebody who may skip it, and not again for 30 days.

An access token of ZITADEL does not say how the person signed in. It names the sign-in, and the event of that sign-in
says it, with the network address.

## Decision

1. **The second factor has three positions:** `nobody`, `some`, and `everyone`. ZITADEL enforces `everyone`. For `some`,
   an administrator chooses teams, roles, and trusted networks. The choice is kept while the rule is off.
2. **tumaata enforces `some`, at each request that names the tenant.** A person in a chosen team, or who holds a chosen
   role now, needs a second factor everywhere. When there are trusted networks, so does anybody who signed in from
   outside them.
3. **The answer is 403 `second_factor_required` with the address of the page that adds one.** The person signs in again
   afterwards. A sign-in through the emergency issuer is let through, because it always has a security key.
4. **The copy of the sign-in history says how a person signed in.** Who cannot be found there is not let in. The API
   waits six seconds for the copy and then answers 503. Therefore `some` cannot be turned on by somebody whose own sign-in
   was not copied: without the process, they could not turn it off.
5. **Pauses last 1, 5, 15, 30, and 60 minutes.** The first comes at the tenth failure, and the next ones after every five
   more. At the thirty-fifth the account stays locked. An administrator can choose other numbers for the first pause
   and for the lock (3 to 100). A sign-in, or somebody who opens the account, starts the count again.
6. **ZITADEL makes the first lock, and the process `sign-in-history` does the rest.** It reads the events every two
   seconds, opens an account after its pause, and locks it at the later steps. Its key may therefore change users.
7. **Whoever has `authorization.sign_in_lock.open` opens an account from tumaata.** The API only writes down the request,
   and the process carries it out. The API still has no key that reaches a user.
8. **An account that somebody locked by hand in ZITADEL** is opened by a person too, never by a pause that ends.
9. **A `high` or `critical` security notice counts at once.** The others count from the first day of the month after they
   were published, so they are told together. The check still runs daily.

## Alternatives

- **An organization in ZITADEL per group,** each with its own policy. A person belongs to one organization, and moving
  them changes who they are.
- **Actions of ZITADEL that put the second factor in the token.** They need an address that ZITADEL can call, and a stop
  of that service stops every sign-in.
- **Asking ZITADEL at each request.** The API would hold a key that reads sessions, and each request would wait for it.
- **The address of each request instead of the sign-in.** A phone that leaves the office would stop in the middle of work.
- **Pauses in ZITADEL.** It can only answer slowly, and not while unknown names are hidden.
- **Pauses in front of the sign-in pages, per network address.** Useful against many accounts at once, and a job for the
  reverse proxy. It does not protect one account from many addresses.

## Consequences

- Somebody who knows an e-mail address can still keep its owner out, at first for a minute. The emergency sign-in and the
  operator's `unlock` do not depend on it.
- Failures during a pause are not counted, because ZITADEL does not check the password then.
- When `sign-in-history` stops, nobody passes a pause, and new sign-ins of people who need a second factor get 503. It
  fails closed. Watch the process like the API.
- Taking over that process now gives control of every account in ZITADEL. It could read the password hashes before. It
  still serves no requests.
- The network address comes from the reverse proxy. A proxy that passes on an `X-Forwarded-For` of the caller lets
  anybody claim to be in the office.
- Going over to the customer's own provider: set the rule to `nobody` first, because its tokens name no sign-in here.

## Validation

- `tests/chains/sign-in-rules-http.postgres.test.ts`: teams, roles, networks, a sign-in that was not copied, and rules that
  are refused.
- `tests/chains/sign-in-locks.postgres.test.ts`: every pause up to the lock, reading all events again, opening by a person,
  and a lock made by hand.
- `erp/runtime/worker/upkeep.test.ts`: the month of an ordinary notice.
- On the entry profile with ZITADEL 4.23.2: a sign-in from outside the network was refused, also with a false
  `X-Forwarded-For`. The address in the answer led to a second factor, and the next sign-in was let in. Thirty-five wrong
  passwords gave each pause and the lock, and opening it through the API worked.

## Implementation status

- [x] The rules, the pauses, the list of locked accounts, and the month of ordinary notices
- [ ] The screens
