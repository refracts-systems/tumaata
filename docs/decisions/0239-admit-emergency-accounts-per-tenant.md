# ADR-0239: Admit Emergency Accounts per Tenant

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-27
- Amends: ADR-0169 (how decision 8 works)
- Compatible with: ADR-0058, ADR-0199, ADR-0202
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/identity-and-principals.md`, `docs/architecture/authorization.md`,
  `docs/operations/authentication.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Identity provider and emergency issuer: [`./0169-select-the-identity-provider-by-deployment-model.md`](./0169-select-the-identity-provider-by-deployment-model.md)
> - Emergency access, another thing: [`./0199-compose-access-from-scope-time-and-exception.md`](./0199-compose-access-from-scope-time-and-exception.md)
> - Current rules: [`../architecture/identity-and-principals.md`](../architecture/identity-and-principals.md)

## Context

ADR-0169 decision 8 gives each deployment a second issuer for the time its identity provider is down. It does not
say how tumaata knows that the provider is down, who may name an emergency account, or what keeps the second issuer
from becoming a quiet way into another person's account or another tenant.

The normal mapping of a subject to an account is global: one row serves every tenant of the person. If a tenant
administrator could write such a row for the emergency issuer, they could name a subject they hold themselves for
a person who also works in another tenant, and read that tenant.

"Emergency access" already means a short role grant (ADR-0199). This is a way to sign in and changes no grant, so
it is called **emergency sign-in**.

## Decision

1. **A tenant designates, and its word counts there only.** A designation names a member and their subject at the
   emergency issuer. It opens that tenant and no other. Every request names its tenant, so each request is
   admitted by the tenant it is for. Without one, as when the application asks which tenants there are, the token
   reaches only the tenants that let it in now.
2. **Two people for each account.** Somebody with `authorization.emergency_sign_in.configure` designates another
   member, never themselves. The member then accepts it, signed in the normal way, after they compared the subject.
   Until then it opens nothing. So nobody can attach their own key to a colleague's account.
3. **The provider is unavailable when its keys cannot be read.** The API asks the normal issuer for its key set,
   keeps the answer for ten seconds, and takes no answer, an error, or an empty set as unavailable. When it is
   back, the same emergency token is refused within ten seconds.
4. **A window is for the outage that a key set does not show**, such as a broken sign-in page. The same capability
   opens it, with a reason, for at most the hours that the access policy allows for emergency access (4 by default,
   never more than 72). It closes by itself.
5. **The application is sent to the issuer that works.** While the provider is unavailable, `GET /auth/config`
   names the emergency issuer, so the sign-in page works in an outage without a change of its own.
6. **Nobody gets in unrecorded.** Each token is recorded once for each tenant it entered, with why it was let in,
   before the request goes on. If that fails, the request fails. The database lets the record take one change,
   its review.
7. **Whoever looks back is told, and so is the person.** An emergency sign-in is a situation of the access flow
   until somebody else with `authorization.emergency_sign_in.review` says whether it was justified. The people with
   that capability are the tenant's security contacts.
8. **An emergency sign-in cannot extend itself.** It has the person's own grants, but it cannot designate or
   accept an account, open a window, or review.
9. **Settings are all or none.** The emergency issuer has every setting of its own, and the API does not start when
   its issuer or key address equals the normal one.

## Alternatives

- **One global mapping, written by the operator.** It is safe against the cross-tenant problem, but every change of
  one tenant's people waits for the operator, who is busiest in an outage.
- **A health address of the provider.** It says that a process runs. The key set is what tokens need, and every
  provider has one.
- **Always accept emergency accounts.** A second door that is always open is a second provider to defend, and
  nobody would notice its use.
- **Local passwords or printed codes.** ADR-0169 keeps tumaata without passwords.

## Consequences

- A tenant sets this up before the outage. `GET /emergency-sign-in/setup` says whether two accounts are accepted.
- An outage that only some networks see opens the emergency path when the API is on the wrong side of it. The path
  still asks for a designated account and its security key.
- Opening a window needs somebody who is signed in. If nobody is, and the provider still publishes its keys, the
  operator stops the provider.
- The emergency issuer decides how strong the sign-in is. tumaata cannot see from its token that a key was used, so
  the issuer has to be set to require one.

## Validation

- `tests/chains/emergency-sign-in.postgres.test.ts`: who designates and accepts, an outage, a window, another
  tenant, the review, and a record that does not change.
- `tests/chains/emergency-sign-in-http.postgres.test.ts`: the configuration in an outage and the tenant of a request.
- `erp/runtime/authentication/oidc.test.ts` and `erp/runtime/config.test.ts`: two issuers and their settings.
- `tests/chains/situation-sources.postgres.test.ts`: who is told.

On 2026-12-27 the entry Compose stack ran with a second ZITADEL 4.22.1. With the first one stopped, a browser with a
virtual security key signed in through the second one. With the first one back, the same token was refused, let in
during a window, and refused after it.

## Implementation status

- [x] Designation, acceptance, admission, windows, records, reviews, and notifications in the API
- [x] A second ZITADEL for the entry Compose stack
- [ ] Screens to set it up, to look back at it, and to choose the emergency issuer during a window
