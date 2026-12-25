# ADR-0189: Send a Purchase Order After a Person Reviews It

- Status: Accepted
- Implementation: Partial (no screen)
- Implemented in: `8d2e302a` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0182 (decision 11: the purchase order e-mail does not start from an event)
- Compatible with: ADR-0082, ADR-0110, ADR-0138, ADR-0148, ADR-0186, ADR-0187, ADR-0188
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0204 (decision 7: a route sends)
- Changes: `docs/architecture/communication.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../architecture/communication.md`](../architecture/communication.md#65-purchase-order-e-mail)
> - Events through PgQue: [`./0182-deliver-committed-events-through-pgque-by-default.md`](./0182-deliver-committed-events-through-pgque-by-default.md)
> - Invoice communication: [`./0148-stage-durable-invoice-communication.md`](./0148-stage-durable-invoice-communication.md)
> - What a confirmed order records: [`./0188-record-purchase-order-facts-at-issuance.md`](./0188-record-purchase-order-facts-at-issuance.md)

## Context

ADR-0182 planned the purchase order e-mail as the second consumer of committed events: confirming an
order would write to its supplier. The code for it kept its messages in memory, was called by nothing,
and showed identifiers instead of the order.

An e-mail to a supplier cannot be taken back. Communication reviews a message before it goes to someone
outside the tenant, and invoices are sent by hand first (ADR-0110, ADR-0148). No record says which
contact of a supplier receives orders, so an automatic e-mail would also have to guess its recipient.

## Decision

1. **A person sends the order.** They open a confirmed order, choose a contact of its supplier, review
   the e-mail, and send it. Confirming an order sends nothing, and Communication no longer consumes
   `procurement.purchase_order.confirmed`.
2. **The body states the order**, in the supplier's language or Indonesian, from the snapshot that
   ADR-0188 keeps. A draft, a cancelled order, and an order without a snapshot are refused. There is no
   attachment, because no stored PDF of an order exists.
3. **A send names what was reviewed.** A preview stores nothing and returns a hash of the recipient and
   the content. The send makes the e-mail again and is refused when the hash differs. What is stored is
   therefore what was reviewed. The sender address is a setting of the deployment and is not in the hash.
4. **A stored e-mail never changes.** Its recipient, content, requester, and time are fixed; PostgreSQL
   refuses a change, a deletion, and a second start after an outcome.
5. **Delivery works as for escalations** (ADR-0141): one job per attempt, five attempts within 24 hours
   of the request, and no automatic resend when the outcome is unknown. Before each attempt the worker
   reads the order again, and an order that is no longer confirmed is not sent.
6. **One e-mail at a time per order and address.** When an earlier one may have arrived, a new one has to
   name it and say why it is sent all the same, as ADR-0148 decision 5 asks.
7. **No production route sends yet.** The activation gates of ADR-0148 (a provider, retention, and
   recovery) apply here too. Without a worker, a request would wait and block its address.

## Alternatives considered

- **Send on confirmation, through the event:** nobody reviews an e-mail that cannot be taken back, and
  the recipient would be a guess.
- **Prepare on confirmation, send by hand:** stores an e-mail for every order, also for those that are
  printed or ordered by telephone.
- **Store each preview:** keeps drafts nobody sent. The hash gives the same assurance.

## Consequences

- Nothing sends an order by itself, so a screen has to show which orders are unsent.
- The escalation e-mail stays the only consumer of committed events. The event itself stays public.
- The account of the worker also needs `procurement.purchase_order.read`.

## Not decided here

A contact marked for purchase orders, automatic sending as an option of a tenant, using the party's
send channel (ADR-0186), an attached PDF, copies to more recipients, and how long e-mails are kept.

## Implementation status

- [x] The stored e-mail, preview, send, and list (decisions 1 to 4 and 6)
- [x] The worker pass, with an injected provider (decision 5)
- [x] Routes that preview an e-mail and list those of an order
- [x] A route that sends, a provider, and a composed worker, which a deployment turns on (ADR-0204
      amends decision 7)
- [ ] A screen
