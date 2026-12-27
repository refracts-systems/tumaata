# ADR-0243: Watch the Sign-In System and Its Secrets

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-27
- Compatible with: ADR-0169, ADR-0202, ADR-0241, ADR-0242
- Supersedes: None
- Amended by: ADR-0244 (ordinary notices are told once a month)
- Superseded by: None
- Changes: `docs/operations/secrets.md`, `docs/operations/authentication.md`, `docs/architecture/authorization.md`,
  `deploy/entry/README.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Every secret and what it may do: [`../operations/secrets.md`](../operations/secrets.md)
> - Sign-in rules: [`./0241-let-administrators-set-the-sign-in-rules.md`](./0241-let-administrators-set-the-sign-in-rules.md)
> - Mockups: `E18-keamanan-login` in [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

ZITADEL published many flaws in the second half of 2026, several of which let a stranger take over an account. Dependabot tells
this repository of a new version, but not the operator of a deployment that already runs.

The secrets had no end. The token of the sign-in pages was valid until 2099 and lay in a file. The keys could be
replaced one by one by hand, and nobody was reminded to.

## Decision

1. **The sign-in pages use a key instead of a token.** Like the other three, they sign a short token of their own for
   each use. No lasting token to ZITADEL is stored.
2. **One command replaces every key,** and the secret of the sign-in cookies. The old cookie secret stays valid until the
   next replacement, so nobody has to sign in again.
3. **A secret lasts a year, and it is a reminder, not a cut-off.** When a key stopped by itself, nobody could sign in. A
   situation opens 30 days before and becomes `high` after the year. A secret without a recorded day counts as due.
4. **A deployment checks its own version of ZITADEL once a day.** It reads the public security notices of ZITADEL at
   GitHub and compares the fixed versions with the version that runs. A `high` or `critical` notice makes the situation
   `high`. The request carries nothing about the deployment, and it can be turned off.
5. **The check is a process of its own, `upkeep`.** It alone talks to an outside service, so it has no key to ZITADEL.
6. **An answer older than three days counts as due.** So does a deployment that never reached GitHub. A check
   that stopped is noticed this way.
7. **`GET /upkeep` needs `authorization.upkeep.read`,** and only shows anything while the deployment has one tenant. With
   more, it is the operator's business, and the log says it.

## Alternatives

- **Keys that stop after a year.** The rule would enforce itself, by an outage of sign-in.
- **Replacing keys on a schedule.** ZITADEL reads them when it starts, so the schedule would restart ZITADEL.
- **Asking osv.dev.** It answers for one version, but it files ZITADEL as a Go module, whose version numbers differ from
  the ones of the releases.
- **Any newer version is due.** ZITADEL releases often, and people would learn to ignore it.
- **Asking ZITADEL for its version.** It does not tell. The name of its image does.

## Consequences

- A notice about 4.0 to 4.22 also counts for 3.x when it names no fix for 3.x. That is too careful at times.
- A notice without a fixed version is not told, because there is nothing to install yet.
- An image without a version in its name, or with another one than its content, cannot be checked rightly.
- Sign-in is away for some seconds while ZITADEL restarts with new keys.

## Validation

- `erp/runtime/worker/upkeep.test.ts`: notices in the forms that ZITADEL uses, the days of a secret, and the settings.
- `tests/chains/upkeep.postgres.test.ts`: the situations, their end, an outage of GitHub, a check that stopped, and a
  second tenant.
- On the entry profile with ZITADEL 4.23.2: signing in with the key, replacing every key, and the same browser staying
  signed in.

## Implementation status

- [x] The key of the sign-in pages, the replacement, the check, the API, and the situation
- [ ] The screen
