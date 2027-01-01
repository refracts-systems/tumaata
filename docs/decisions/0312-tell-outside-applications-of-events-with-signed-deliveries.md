# ADR-0312: Tell Outside Applications of Events with Signed Deliveries

- Status: Accepted
- Implementation: Partial
- Date: 2027-01-01
- Amends: ADR-0311 (decision 8: a manifest can name events now)
- Amended by: ADR-0313 (the name and the right come from the object that the module declares)
- Compatible with: ADR-0019, ADR-0182, ADR-0187, ADR-0309
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/integration-architecture.md`, `docs/architecture/identity-and-principals.md`,
  `docs/architecture/pgque-messaging.md`, `docs/operations/event-delivery.md`, `docs/operations/secrets.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Contract: [`../architecture/integration-architecture.md`](../architecture/integration-architecture.md#events-to-applications)
> - How an application signs in: [`./0311-let-an-outside-application-sign-in-with-its-own-key.md`](./0311-let-an-outside-application-sign-in-with-its-own-key.md)
> - How events are delivered: [`./0182-deliver-committed-events-through-pgque-by-default.md`](./0182-deliver-committed-events-through-pgque-by-default.md)

## Context

An installed application can read tumaata, but it has to ask again and again whether something happened. A courier that hears of a delivery an hour
late is of little use. So tumaata has to call the server of somebody else, at an address that they chose. That server may be down, slow, or
gone, and it must be able to tell a message of tumaata from a forged one.

## Decision

1. **A manifest names the events and one address.** The administrator approves both with the rest of it. The address is an `https` name on
   the internet. An application can listen only to an event about something that it also asks to read.

2. **A module decides which of its events are for applications**, with `toApplications` in the catalog entry. The name of the object is
   the one that the module declares in its manifest, with the right to read it. That name is part of the contract.

3. **A message says what happened and to which object, and nothing of its content.** The application reads the rest through the API, with what it
   may do at that moment. So a wrong address gets ids and no amounts, and there is one way out for business data.

4. **Who is told is decided for each event and again before each attempt:** the application is installed in that tenant, listens, holds the
   right, and covers the legal entity. An application that is limited to some legal entities does not hear of an event without one.

5. **A deployment signs with its own Ed25519 key**, as `v2a` of Standard Webhooks says. The id of the installation is in what is signed, so that a
   message to one application is worthless at another. Applications get only the public key, at an open endpoint. The secret key is with the
   event worker alone. Without a key nothing is sent, and a manifest that listens is refused.

6. **The event worker writes one delivery for each application, and sends it afterwards.** It serves every tenant. An attempt that gets
   no 2xx within 15 seconds is repeated after 5 seconds, 5 and 30 minutes, and 2, 5, 10, 14, 20, and 24 hours. Then it is given up, and an
   administrator can start it over. A 410 ends it at once. At most five of one application are under way at a time.

7. **tumaata does not reach its own network through an application.** Each address is checked where the connection is made, and only public
   ones pass. No redirect is followed, and nothing that the server writes is kept.

## Alternatives Considered

- **The whole document in the message:** rejected. It saves the application a request, but it sends business data to an address that a manifest
  names, and it is a second contract for each document, beside the API.
- **A shared secret for each installation** (`v1` of Standard Webhooks): rejected. More libraries know it, but tumaata would have to keep a secret that
  forges messages for every application, and show it to an administrator once to copy it.
- **Minisign**, as for the files of extensions: rejected. It signs files that are checked once, and has no time and no receiver in what it signs.
- **Only asking** (`GET` for what is new): rejected as the only way, because it is late or wasteful. An application that missed events can
  still read the lists.
- **A process of its own for sending:** rejected for now. It is one more thing to run, and the event worker already serves every tenant.

## Consequences

- An application needs a library for `v2a`, or about ten lines with Ed25519. Its maker has to refuse old messages and ignore repeated ones.
- Events may come twice and in another order, and an application reads the present state of an object, not the state at the event.
- A new public name of an object or event is a promise. Changing one needs a new version of the event.
- An application on a private network cannot be told. It can ask.
- The event worker needs a way to the internet, which it did not need before.

## Implementation status

Compared with the code on 2027-01-01.

- [x] Five events, the signature, repeating, and the list of deliveries (decisions 1 to 7)
- [ ] A situation when an application does not answer for days
- [ ] A test message that an administrator can send

## Validation

- `framework/modules/integrations/tests/webhook-signature.test.ts` has the test vector of the specification.
- `framework/modules/integrations/tests/webhook-transport.test.ts` covers private addresses, redirects, and a certificate that nobody vouches for.
- `framework/modules/integrations/tests/application-deliveries.postgres.test.ts` covers another tenant, another legal entity, a removal before an
  attempt, repeating, giving up, and starting over.
- `erp/runtime/worker/application-events.postgres.test.ts` brings a committed event through the worker, and refuses half a pair of keys.
