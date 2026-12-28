# ADR-0241: Let Administrators Set the Sign-In Rules

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-27
- Compatible with: ADR-0058, ADR-0169, ADR-0239, ADR-0240
- Supersedes: None
- Amended by: ADR-0244 (a second factor for some people, pauses, and opening an account from tumaata)
- Superseded by: None
- Changes: `docs/architecture/identity-and-principals.md`, `docs/operations/authentication.md`,
  `deploy/entry/README.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Identity provider: [`./0169-select-the-identity-provider-by-deployment-model.md`](./0169-select-the-identity-provider-by-deployment-model.md)
> - Emergency sign-in: [`./0239-admit-emergency-accounts-per-tenant.md`](./0239-admit-emergency-accounts-per-tenant.md)
> - Current rules: [`../architecture/identity-and-principals.md`](../architecture/identity-and-principals.md)
> - Mockups: `E17-masuk-dan-login-ulang` and `E18-keamanan-login` in [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

The owner decided that a required second factor is the administrator's choice, to be turned on and off. The provider
enforces it, with the number of failed attempts and the length of a session. A self-hosted deployment runs its own
ZITADEL, whose console has these rules among hundreds of others.

What ZITADEL 4.23.2 lets a caller do was tried on a running one:

| Permission                             | What it also gives                                                                  |
| -------------------------------------- | ----------------------------------------------------------------------------------- |
| `iam.policy.read` + `iam.policy.write` | the other policies; not users, clients, organizations, or external providers        |
| `user.write`                           | setting anybody's password and e-mail address: taking over any account              |
| `iam.write`                            | the lifetime of tokens, and also mail servers and the rest of the instance settings |

`ZITADEL_SYSTEMAPIUSERS` names a user by its public key, and its own role can hold exactly the permissions listed.

## Decision

1. **An administrator reads and changes two rules in tumaata:** whether everybody needs a second factor, and after how
   many failed attempts an account is locked (3 to 100, or never). `GET` and `PUT /sign-in-rules` need
   `authorization.sign_in_rules.configure`. The change needs a fresh sign-in (ADR-0240), and tumaata keeps who made
   it, because ZITADEL knows only that tumaata did.
2. **The provider stays the authority.** tumaata reads the rules from it every time and keeps no copy.
3. **The API holds a key for policies only.** It signs its own one-minute tokens, so there is no password or access
   token to steal. The key can weaken the rules; it cannot touch a user, a client, or an external provider.
4. **The API cannot unlock an account.** That needs `user.write`. The operator unlocks with a separate key that the
   API never sees, or an administrator of ZITADEL does it in its console.
5. **A session lasts eight hours, set at deployment.** The screen shows it. Changing it needs `iam.write`, so the
   operator does it in ZITADEL, for the sign-in checks and the tokens together.
6. **One tenant at a time.** The provider has one set of rules for everybody. Once another tenant has members, nobody
   changes them from tumaata.
7. **It works for the ZITADEL beside tumaata.** Without `TUMAATA_ZITADEL_RULES_KEY`, the customer keeps the rules in
   their own provider and the answer says `own_provider`.
8. **The emergency issuer has fixed rules:** always a security key, and no lock, so that a stranger cannot close the
   way in that is left. Somebody signed in through it cannot change the rules.

A new deployment starts with no required second factor, a lock after ten attempts, and pages that do not tell an
unknown name from a wrong password.

## Alternatives

- **An account with an administrator role in ZITADEL.** The smallest role that changes policies also manages users.
- **Unlocking from tumaata.** Whoever takes over the API could then take over every account.
- **A lock that ends by itself.** ZITADEL has none.
- **No lock.** ZITADEL offers no other limit on password attempts for one account.
- **Only ZITADEL's console.** Nothing to build, but the customer's administrator needs an account with far more power.

## Consequences

- Somebody who knows an e-mail address can lock its account with ten wrong passwords. Two administrators in ZITADEL,
  or the operator's `unlock`, are the way back.
- A required second factor applies from the next sign-in. A session that is already open keeps running for up to eight
  hours.
- ZITADEL's sign-in pages keep settings for 15 minutes, and use the old ones once more after that. The entry profile
  turns this off with `API_CACHE_ENABLED=false`; otherwise a rule seems to do nothing.
- A policy set on an organization in ZITADEL goes before the one that tumaata changes.
- ZITADEL reads the starting values on its first start only. An older deployment sets them in its console.

## Validation

- `tests/chains/sign-in-rules-http.postgres.test.ts`: who may change the rules, a second tenant, another provider, an
  outage, and that the other settings of a policy are kept.
- On the entry profile with ZITADEL 4.23.2: with the rule on, a password leads to setting up a second factor; with it
  off, to tumaata. The third wrong password locks at a limit of three, and `unlock` lets the person in again.

## Implementation status

- [x] The rules in the API, and the keys and starting values in the entry profile
- [ ] The screen
