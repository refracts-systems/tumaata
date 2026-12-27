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

## Secrets of tumaata

| Secret                                | Who has it                | What it may do                                          | Lasts      |
| ------------------------------------- | ------------------------- | ------------------------------------------------------- | ---------- |
| `DATABASE_URL`                        | API, workers, migrations  | Everything its database role may do                     | No end     |
| `POSTGRES_REPLICA_URL`                | API, with a replica       | Read the replica                                        | No end     |
| `TUMAATA_POSTGRES_CONSISTENCY_SECRET` | API, with a replica       | Sign the marks that say how new a read must be          | No end     |
| `TUMAATA_SMTP_PASSWORD`               | E-mail worker             | Send e-mail as the company                              | The relay's choice |
| `TUMAATA_ZITADEL_RULES_KEY`           | API                       | Read and change ZITADEL's policies; no user             | No end     |
| `TUMAATA_ZITADEL_HISTORY_KEY`         | `sign-in-history`         | Read every event of ZITADEL, password hashes included   | No end     |

- **`DATABASE_URL`:** the entry profile uses one role with every right, `postgres`, with an example password. In
  production give each process [its own role](./database-roles.md). To replace it, set a new password for the role and
  restart the processes that use it.
- **The two ZITADEL keys:** delete `rules.env` from the `tumaata-entry-identity-api` volume, or `history.env` from
  `tumaata-entry-identity-history`. Run `identity-secrets` again, which makes a new pair, and restart `zitadel` and then
  the process that has the key. The old key stops when ZITADEL has restarted.
- **The consistency secret and the SMTP password:** set the new one and restart. Marks that are still out are refused
  and the read goes to the primary.

## Secrets of ZITADEL in the entry profile

`identity-secrets` makes these once. They are files in Compose volumes, which only root on the host can reach.

| Secret                  | Where                                    | What it may do                                       | Lasts      |
| ----------------------- | ---------------------------------------- | ---------------------------------------------------- | ---------- |
| `masterkey`             | `tumaata-entry-identity-secrets`         | Decrypt what ZITADEL stores encrypted                | No end     |
| `operator.key`          | `tumaata-entry-identity-secrets`         | Read and change every user: whoever has it can take over an account | No end |
| `steps.yaml`            | `tumaata-entry-identity-secrets`         | Holds the administrator's first password             | Until the first sign-in, which asks for a new one |
| `setup.pat`             | `tumaata-entry-identity-secrets`         | Administer ZITADEL                                   | Until `identity-setup` ends; it deletes the account |
| Password of `identity-postgres` | `compose.yaml`                   | Everything in ZITADEL's database                     | No end; an example, replace it |
| `login-client.pat`      | `tumaata-entry-identity-login`           | Act for the sign-in pages: start and finish sign-ins | 2099       |
| Cookie secret in `.env` | `tumaata-entry-identity-login`           | Protect the session cookies of the sign-in pages     | No end     |

- **`login-client.pat`** lasts so long because nobody can sign in once it has ended. To replace it, make a new token for
  the `login-client` user in ZITADEL's console, put it in the file, restart `zitadel-login`, and delete the old token.
- **`operator.key`:** as the two keys above.
- **The cookie secret:** replace the line and restart `zitadel-login`. Everybody signs in again.
- **`masterkey`** cannot be replaced by a restart; ZITADEL cannot read its database without the old one. Back it up
  apart from the database.

The emergency ZITADEL has its own of all of these except the operator's and the two for tumaata.

## Once a year

1. Compare this page with `.env.schema`, where secrets are marked `@sensitive`, and with the volumes above.
2. Replace the keys that have no end. Do it at once when somebody who could read them leaves.
3. Look in ZITADEL's console for service users and tokens that nobody here knows.
