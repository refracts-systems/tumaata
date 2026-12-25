# ADR-0204: Send Stored E-mail Through the Relay of a Deployment

- Status: Accepted
- Implementation: Implemented
- Implemented in: `da162fe7` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0141 (decision 4: names the first provider), ADR-0189 (decision 7: a route sends), ADR-0201
  (a route starts a reminder run)
- Compatible with: ADR-0138, ADR-0148, ADR-0149, ADR-0182
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/communication.md`, `docs/operations/email-delivery.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../architecture/communication.md`](../architecture/communication.md#68-sending)
> - Running it: [`../operations/email-delivery.md`](../operations/email-delivery.md)
> - Escalations: [`./0141-send-situation-escalations-by-email.md`](./0141-send-situation-escalations-by-email.md)

## Context

Escalations, purchase orders, and payment reminders are stored, checked again before each attempt, and
retried within limits. None of them leaves a deployment, because no provider and no worker was chosen.

What a sender may conclude from an error decides whether a customer gets a reminder twice.
[RFC 1047](https://datatracker.ietf.org/doc/rfc1047/) describes the gap: a relay can hold a message while the
sender has not read its answer yet. Odoo shows such a message as failed and offers
[Retry](https://www.odoo.com/documentation/19.0/applications/general/email_communication/faq.html), without
saying that it may have arrived. The evaluation adapter of ADR-0149 is at the other extreme: it calls every
error unknown, so a wrong password would leave each message to an operator.

## Decision

1. **The first provider is an SMTP relay.** Every mail service and every company mail server offers one, so a
   deployment needs no code of ours to choose. Another provider is another adapter behind the same port.
2. **The error is judged by whether the message body was read.** The client reads the body only after the
   relay said to go on. Before that, nothing can have arrived. After it, only the relay's own answer to the
   message proves a refusal, and everything else is unknown and never resent.
3. **A lasting refusal is permanent only when it is about the message:** its recipient or its content. A
   refused password, sender, or certificate is a wrong setting and is tried again within the limits of
   ADR-0141, so that correcting the setting still sends what waits.
4. **The connection is always encrypted and signed in**, with TLS from the start or a mandatory upgrade.
   There is no setting to turn either off.
5. **One switch says that a deployment sends**, off by default. While it is off, sending an order and
   starting a reminder run are refused before anything is stored. Withdrawing a run always works.
6. **The worker refuses to start** when it cannot sign in, or when its account misses a right that one of the
   kinds needs. Messages that wait in silence would be worse.
7. **Invoices stay out.** They carry a file and stay behind the gates of ADR-0148.

ADR-0148 asks for a decision on retention before activation. A stored e-mail of these three kinds is kept
like the record that it is about, and nothing deletes it. A deployment accepts that by turning the switch on.

## Alternatives considered

- **An HTTP provider first (SES, Postmark, Resend):** gives a lookup by id and bounce events, but ties every
  installation to one service, also those with a mail server of their own.
- **Relay settings per tenant, on a screen:** puts a password into the database and lets one tenant send
  as another. The sender belongs to the deployment until a tenant can prove its domain.
- **Send without a switch, and let the API find out whether a worker runs:** a worker that is away for an
  hour would then look like one that does not exist.
- **Reuse the evaluation adapter:** it requires one PDF and cannot tell a refusal from a lost answer.

## Consequences

- A relay accepts a message for delivery; that it reached a person is not known. Bounces go to the sender's
  mailbox.
- A connection is opened per message. That is slower than a shared one, but what is known about one message
  never depends on another.
- A worker serves one tenant, like the one of Situations.

## Not decided here

Bounces read by the system, a sender per tenant or legal entity, attachments, and sending more than one
message over a connection.

## Implementation status

Implemented as of 2026-12-24.

- [x] The SMTP transport and what each error means (decisions 1 to 4)
- [x] The switch and the routes that send an order, start a reminder run, and withdraw it (decision 5)
- [x] The worker, `pnpm run email-worker`, and its bundle (decision 6)
