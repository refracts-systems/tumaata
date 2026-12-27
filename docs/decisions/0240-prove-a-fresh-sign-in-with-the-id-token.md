# ADR-0240: Prove a Fresh Sign-In with the ID Token

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-27
- Amends: ADR-0169 (how decision 9 works)
- Compatible with: ADR-0058, ADR-0239
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/identity-and-principals.md`, `docs/architecture/api.md`,
  `docs/operations/authentication.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Identity provider and step-up: [`./0169-select-the-identity-provider-by-deployment-model.md`](./0169-select-the-identity-provider-by-deployment-model.md)
> - Emergency sign-in: [`./0239-admit-emergency-accounts-per-tenant.md`](./0239-admit-emergency-accounts-per-tenant.md)
> - Current rules: [`../architecture/identity-and-principals.md`](../architecture/identity-and-principals.md)
> - Mockups: `E17-masuk-dan-login-ulang` and `E18-keamanan-login` in [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

ADR-0169 decision 9 asks for a sign-in of the last five minutes with a second factor before a sensitive action, and
reads `auth_time`, `amr`, and `acr` from the access token. ZITADEL does not put them there.
[Its documentation](https://zitadel.com/docs/apis/openidoauth/claims) lists `auth_time`, `amr`, and `acr` for the ID
token only: not for the JWT access token, userinfo, or introspection. A running 4.22.1 agrees:

| Request | ID token |
| --- | --- |
| First sign-in with a password and a security key | `amr: ["pwd", "user", "mfa"]`, `auth_time` of the sign-in |
| `prompt=login` | the person signs in again, with a new `auth_time` |
| `max_age=0` | no new sign-in, with the old `auth_time` |

The same decision ties the check to a capability. A capability is also checked for reads: whoever may give roles
also needs that capability to see the requests for them, and would be asked to sign in to look at a list.

## Decision

1. **The ID token of the fresh sign-in is the proof.** The web application sends it once to `POST /auth/step-up`
   with the access token it got at the same time. The API checks its signature, issuer, the client ID as audience,
   the same person as the access token, `mfa` in `amr`, and an `auth_time` of the last five minutes.
2. **The proof belongs to one access token and ends five minutes after the sign-in.** PostgreSQL keeps the hash of
   the access token and the time of the sign-in. Another device of the same person proves its own.
3. **The action says that it needs it, not the capability.** A sensitive endpoint is marked `NeedsStepUp` in the API
   contract, and `BearerAuth` checks the mark. Without a proof the answer is 403 with `step_up_required`, and
   nothing was done, so the client can repeat the request. Reads and scheduled work are never asked.
4. **These actions are marked:** paying a supplier, paying an advance, a refund, and reversing a payment; adding or
   confirming a bank account of a party; opening or closing a period, and reversing a journal; giving or changing a
   direct capability, a role grant, a role's capabilities, a team member, a duty exception, or emergency access;
   and changing emergency accounts or opening an emergency window.
5. **It is off until the web application can ask.** `TUMAATA_STEP_UP=required` turns it on for a deployment. Turned
   on now, nobody could pay or give access from the screens.
6. **An ID token is not an access token.** ZITADEL signs both alike and names the API as an audience of both, so the
   API refuses a bearer token that carries `at_hash`.

## Alternatives

- **An action in ZITADEL that adds the claims to the access token.** It needs one more service that ZITADEL calls for
  every token, and other providers need something else.
- **The ID token with every sensitive request.** Nothing is stored, but each client has to keep an ID token and
  attach it to the right requests.
- **Asking ZITADEL for the session.** It needs a credential with rights in ZITADEL and works for one provider.
- **RFC 9470.** It has the API answer with the `acr_values` or `max_age` it wants, and read the result from the access
  token or introspection. ZITADEL gives them in neither. A provider that does can be read the same way later.

## Consequences

- The web application asks with `prompt=login`, because ZITADEL ignores `max_age`.
- Before it is turned on, everybody who does one of these actions needs a second factor. Without one the proof is
  refused with `step_up_single_factor`.
- Clerk states the age of each factor in its session token (`fva`), not in `amr`. Its adapter has to read that.
- A new sensitive endpoint is protected only when somebody marks it.

## Validation

- `tests/chains/step-up-http.postgres.test.ts`: a refused action, the proofs that are rejected, one access token, the
  five minutes, and a deployment that does not require it.

## Implementation status

- [x] The proof, the marked actions, and the switch in the API
- [ ] The web application signs the person in again and repeats the request
- [ ] The factor age of Clerk
