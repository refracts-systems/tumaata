# Event Delivery

> **Status:** Operating procedure
>
> **Related documents**
>
> - Rules: [`../architecture/pgque-messaging.md`](../architecture/pgque-messaging.md)
> - Decision: [`../decisions/0182-deliver-committed-events-through-pgque-by-default.md`](../decisions/0182-deliver-committed-events-through-pgque-by-default.md)
> - Database roles: [`./database-roles.md`](./database-roles.md)

Committed events reach their consumers through PgQue, which the migrations install. PgQue does
nothing by itself: the **event worker** closes batches, delivers them, brings retries back, and
rotates the tables.

## Run

```sh
pnpm run event-worker
```

Every installation needs at least one, and the entry profile starts it. It serves all tenants, needs only `DATABASE_URL`, and several
may run at once. While none runs, events wait and nothing is lost.

When it starts, it subscribes each consumer. A consumer that is new to PgQue also gets the outbox events
of its types that it has no receipt for, back to its replay window (24 hours for escalation e-mail).

## Watch

Once a minute the worker logs `event delivery` with the figures below. It logs
`event delivery needs an operator` as a warning when one is out of range.

| Figure | Warning | What to do |
| --- | --- | --- |
| `deadLetters` | Above 0 | See below |
| `consumers[].lagSeconds` | Above 300 | A consumer fails or has stopped; look for `event consumer failed` or `event delivery failed` |
| `tickAgeSeconds` | Above 300 | The ticker fails; look for `event delivery pass failed` |
| `queueBytes` | None | Growth without end means that a stopped consumer blocks rotation |

If no such line appears at all, no worker runs.

## Dead letters

An event that fails six times is set aside, and later events go on. Its reason is the name of the
error.

```sql
select dl_id, dl_time, dl_reason, ev_type, ev_data from pgque.dlq_inspect('tumaata_events');
```

Fix the cause first. Then send one event, or all of them, again. Consumers that already handled an
event skip it.

```sql
select pgque.dlq_replay(<dl_id>);
select * from pgque.dlq_replay_all('tumaata_events');
```

To give an event up, close it with your name and the reason:

```sql
select messaging.close_dead_letter(<dl_id>, '<who decided>', '<why>');
```

Do not delete the row by hand: `messaging.delivery_operator_actions` would then not show who did it. That
table keeps every closed event and removed consumer, and its rows cannot be changed.

## Tell applications

An installed application can be told of events ([ADR-0312](../decisions/0312-tell-outside-applications-of-events-with-signed-deliveries.md)). This is off
until the deployment has a key to sign with.

1. Make a pair with `pnpm run application-event-key`.
2. Give `TUMAATA_APPLICATION_EVENTS_PUBLIC_KEYS` to the API and the event worker, and
   `TUMAATA_APPLICATION_EVENTS_SECRET_KEYS` to the event worker only. It does not start with one and not the other.
3. Let the event worker reach port 443 of the internet. It refuses each address of a private network by itself.

`GET /applications/<id>/deliveries` shows the last hundred of an application. One that got no good answer ten times, in
about three days, is `given_up` with the reason. `POST /applications/deliveries/<id>/again` starts it over. Finished ones are deleted after
90 days.

To replace the key, add the new public one to both, and wait until the applications know it. Then set both secret keys, separated by a
space, so that each event has two signatures. When no application uses the old key anymore, remove both its halves. After
a leak, replace it at once: the applications refuse events until they read the new public key from `GET /applications/event-keys`, and
what they refused is tried again.

## Remove a consumer

A consumer that no longer exists in the code keeps its position and blocks rotation. Removing it gives
that position up. It is refused while the consumer has dead letters, because PgQue would drop them too.

```sql
select messaging.remove_event_consumer('<consumer id>', '<who decided>', '<why>');
```

## Restore

PgQue compares transaction ids. A **logical** restore (`pg_dump` and `pg_restore`) into another
server can leave PgQue ahead of that server. New events would then be skipped for good, without an
error (reported as [NikolayS/PgQue#404](https://github.com/NikolayS/PgQue/issues/404)). The API and the
event worker refuse to start in that state with `EventDeliveryStateAhead`.

After **every** logical restore, also when nothing refuses to start:

1. Keep the API and all workers stopped.
2. Create the roles `pgque_reader`, `pgque_writer`, and `pgque_admin` if the server lacks them.
   `pg_dump` does not contain roles.
3. Restore the database.
4. Rebuild PgQue. This replaces the `pgque` schema, with its waiting retries and dead letters, by an
   empty installation. The outbox and the receipts stay.

   ```sh
   pnpm run event-worker:rebuild
   ```

5. Start the event worker and wait for `event consumer registered` with the number of events sent again.
6. Start the API and the other workers.

Events older than a consumer's replay window are not sent again. A physical backup or a replica keeps
the transaction ids and needs none of this.

## Upgrade PgQue

An upgrade is a new migration with the unmodified `pgque.sql` of the new release. Add its path to
`installers` in `erp/runtime/migrator/rebuild-event-delivery.ts`, so that a rebuild ends at the same
version.
