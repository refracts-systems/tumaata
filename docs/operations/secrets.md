# Secrets

> **Status:** Canonical
>
> **Owns:** which secrets a deployment has, what each one may do, how long it lasts, and how to replace it.
>
> **Related documents**
>
> - Signing in: [`./authentication.md`](./authentication.md)
> - Database roles: [`./database-roles.md`](./database-roles.md)
> - E-mail: [`./email-delivery.md`](./email-delivery.md)
> - Entry deployment: [`../../deploy/entry/README.md`](../../deploy/entry/README.md)

A new secret gets a row here in the change that adds it. Give each process only the ones in its column. When a secret
may have leaked, replace it first and look into it afterwards.

There is no secret in the browser: the web application signs in with PKCE, and tumaata has no client secret. tumaata
gives no API keys to other systems.

Every secret is replaced once a year. Nothing stops working on that day, because an outage of sign-in would be worse than
an old key. Instead [a daily check](./authentication.md#upkeep-of-the-sign-in-system) opens a situation 30 days before,
and again as urgent after it. The name in the first column is the one it uses.

## Secrets of tumaata

| Name              | Setting                       | Who has it               | What it may do                                        |
| ----------------- | ----------------------------- | ------------------------ | ----------------------------------------------------- |
| `database`        | `DATABASE_URL`                | API, workers, migrations | Everything its database role may do                   |
| `smtp`            | `TUMAATA_SMTP_PASSWORD`       | E-mail worker            | Send e-mail as the company                            |
| `sign-in-rules`   | `TUMAATA_ZITADEL_RULES_KEY`   | API                      | Read and change ZITADEL's policies; no user           |
| `sign-in-history` | `TUMAATA_ZITADEL_HISTORY_KEY` | `sign-in-history`        | Read every event of ZITADEL, password hashes included, and change every user |
| `application-events` | `TUMAATA_APPLICATION_EVENTS_SECRET_KEYS` | `event-worker`    | Write to installed applications as this deployment    |

With a replica, the API also has `POSTGRES_REPLICA_URL`, to read it, and `TUMAATA_POSTGRES_CONSISTENCY_SECRET`, to sign the
marks that say how new a read must be. Add `replica`, `consistency`, and
`application-events` to `TUMAATA_SECRET_DATES` to be reminded of them.

- **`database`:** the entry profile uses one role with every right, `postgres`, with an example password. In production give
  each process [its own role](./database-roles.md). To replace it, set a new password for the role, restart the processes
  that use it, and write the day in `TUMAATA_SECRET_DATES`. Until a day is written there, the check asks for it.
- **`smtp` and `consistency`:** set the new one, restart, and write the day down. Marks that are still out are refused and
  the read goes to the primary.
- **`application-events`:** replace it [in three steps](./event-delivery.md#tell-applications), so that no application misses an event.
- **The two keys for ZITADEL:** see below.

## Secrets of ZITADEL in the entry profile

`identity-secrets` makes these. They are files in Compose volumes, which only root on the host can reach.

| Name           | Where                                             | What it may do                                                      |
| -------------- | ------------------------------------------------- | ------------------------------------------------------------------- |
| `login-client` | `login-client.key`, `tumaata-entry-identity-login`   | Act for the sign-in pages, which can also change users              |
| `login-cookie` | `.env`, `tumaata-entry-identity-login`               | Protect the session cookies of the sign-in pages                    |
| `operator`     | `operator.key`, `tumaata-entry-identity-secrets`     | Read and change every user: whoever has it can take over an account |

[One command](../../deploy/entry/README.md#new-keys) replaces these three and the two keys of tumaata, and writes the day
down. The holder of a key signs a token of its own for each use, so no lasting token is stored anywhere.

These are not replaced every year:

- **`masterkey`** decrypts what ZITADEL stores encrypted. ZITADEL cannot read its database without it, so it stays. Back it
  up apart from the database.
- **`steps.yaml`** holds the administrator's first password, which the first sign-in replaces.
- **`setup.pat`** may administer ZITADEL. `identity-setup` deletes the file and its account when it ends.
- **The password of `identity-postgres`** in `compose.yaml` is an example. Replace it before other people use ZITADEL, and
  write `identity-database=` with the day in `TUMAATA_SECRET_DATES`.

The emergency ZITADEL has its own of all of these except the operator's and the two for tumaata. The check calls them
`emergency-login-client` and `emergency-login-cookie`.

## Once a year

1. Compare this page with `.env.schema`, where secrets are marked `@sensitive`, and with the volumes above.
2. Look in ZITADEL's console for service users and tokens that nobody here knows.
