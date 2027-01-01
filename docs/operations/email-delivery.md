# E-mail Delivery

> **Status:** Operating procedure
>
> **Related documents**
>
> - Rules: [`../architecture/communication.md`](../architecture/communication.md#68-sending)
> - Decision: [`../decisions/0204-send-stored-email-through-the-relay-of-a-deployment.md`](../decisions/0204-send-stored-email-through-the-relay-of-a-deployment.md)
> - Escalations need the event worker: [`./event-delivery.md`](./event-delivery.md)

The **e-mail worker** sends situation escalations, purchase orders, and payment reminders through the SMTP
relay of the deployment. Without it, none of them is sent.

## Prepare

The [entry profile](../../deploy/entry/README.md#workers) makes the account of step 2, and sets the tenant, the account,
and the name of the process.

1. Choose a relay that accepts signed-in connections over TLS, and a sender address on a domain you own.
   Set up SPF, DKIM, and DMARC for that domain with the relay's provider.
2. Create a service account in each tenant with these capabilities for the whole tenant. A right that is
   missing stops the worker at its start.

   | Capability                         | For                   |
   | ---------------------------------- | --------------------- |
   | `communication.communication.send` | Every kind            |
   | `procurement.purchase_order.read`  | Purchase orders       |
   | `settlement.report.read`           | Reminders             |
   | `billing.document.read`            | Reminders             |
   | `accounting.legal_entity.read`     | Reminders             |
   | `party.read`                       | Reminders             |

3. Set the variables. `.env.schema` describes them.

   | Variable                                        | Where      | Value                                       |
   | ----------------------------------------------- | ---------- | ------------------------------------------- |
   | `TUMAATA_EMAIL_SENDING`                         | API, worker | `true`                                     |
   | `WORKER_TENANT_ID`, `WORKER_ID`                 | Worker     | The tenant, and a name for this process     |
   | `TUMAATA_EMAIL_WORKER_USER_ID`                  | Worker     | The service account                         |
   | `TUMAATA_EMAIL_SENDER_ADDRESS`                  | Worker     | The sender; name and reply-to are optional  |
   | `TUMAATA_SMTP_HOST`, `TUMAATA_SMTP_PORT`        | Worker     | The relay; the port is 465 when left out    |
   | `TUMAATA_SMTP_SECURITY`                         | Worker     | `tls` (usually 465) or `starttls` (587)     |
   | `TUMAATA_SMTP_USER`, `TUMAATA_SMTP_PASSWORD`    | Worker     | The sign-in; keep the password in a secret store |

Turning the switch on also accepts that the e-mails stay stored as long as what they are about. Escalations
older than a day are not sent when the worker first starts; they end as `deadline-passed`.

## Run

```sh
pnpm run email-worker
```

One process serves one tenant, and several may run for the same tenant. It logs `e-mail worker started`
after it signed in to the relay and finished a first pass.

## Try it without a real relay

[Mailpit](https://mailpit.axllent.org) is a mail server for tests. It takes every message and delivers none, and shows
them on a page. The worker demands TLS and a sign-in, so give Mailpit both. The certificate of the tests is for
`localhost` only; never use it anywhere else.

```sh
echo 'test:test-only' > /tmp/mailpit-users
cert=framework/modules/integrations/tests/fixtures
mailpit --smtp 127.0.0.1:1587 --listen 127.0.0.1:8025 --smtp-auth-file /tmp/mailpit-users \
  --smtp-tls-cert $cert/smtp-test-cert.pem --smtp-tls-key $cert/smtp-test-key.pem \
  --smtp-require-starttls --enable-chaos
```

Then start the worker with `NODE_EXTRA_CA_CERTS=$cert/smtp-test-cert.pem`, host `localhost`, port `1587`, and
`starttls`. Read the messages at `http://127.0.0.1:8025`. With `--enable-chaos` the page can make it refuse a sign-in, a
sender, or a recipient.

## Watch

| Log line | Meaning | What to do |
| --- | --- | --- |
| The process ends at its start | The settings, the sign-in, or a right is wrong | Correct what the error names |
| `e-mail not accepted temporary` | Nothing was sent; it is tried again within 24 hours | Look at the step and the code: `AUTH` is the password, `MAIL FROM` the sender, `CONN` the network or the certificate |
| `e-mail not accepted permanent` | The relay refuses this recipient or this message | Correct the address, then send again |
| `e-mail not accepted unknown` | The answer was lost, so it may have arrived | Look in the relay's log. See below |
| `e-mail pass failed` | The database or a right; the next pass runs | Look at the named error |

An unknown message is `reconciling` and is never sent again by itself. An escalation gets an operator's
decision, and an order can be sent again by naming the earlier e-mail and a reason
([communication.md](../architecture/communication.md) §6.4 and §6.5).

A bounce arrives in the mailbox of the sender or of the reply-to address. Nothing in tumaata reads it.

## Stop sending

Set `TUMAATA_EMAIL_SENDING=false` for the API and restart it, then stop the worker. What waits is not
sent; after 24 hours a worker that starts again ends it as `deadline-passed`.
