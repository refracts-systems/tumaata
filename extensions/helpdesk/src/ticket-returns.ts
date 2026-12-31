import { and, asc, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type {
  CustomerReturn,
  SalesDocumentServiceContract,
} from "../../../erp/modules/sales/mod.ts"
import type { DatabaseFailure, DatabaseService } from "../../../framework/foundation/mod.ts"
import { ticketReturns } from "../db/schema.ts"
import { TicketInvalidState, TicketNotFound, TicketReturnRefused } from "./errors.ts"
import type { TicketHistory, TicketRow } from "./history.ts"
import {
  ListCustomerReturnsInput,
  OpenCustomerReturnInput,
  type TicketReturn,
  type TicketReturns,
} from "./return-contract.ts"

type LinkRow = typeof ticketReturns.$inferSelect

type Caller = Pick<Schema.Schema.Type<typeof OpenCustomerReturnInput>, "principal" | "tenantId">

type Tickets = {
  readonly lock: (
    tenantId: string,
    ticketId: string,
  ) => Effect.Effect<TicketRow, TicketNotFound | DatabaseFailure>
  readonly works: (
    principal: Caller["principal"],
    row: TicketRow,
  ) => Effect.Effect<boolean, DatabaseFailure | Schema.SchemaError>
  readonly read: (
    query: Caller & { readonly ticketId: string },
  ) => Effect.Effect<TicketRow, TicketNotFound | DatabaseFailure | Schema.SchemaError>
  readonly isUnresolved: (status: TicketRow["status"]) => boolean
}

const toReturn = (row: LinkRow, customerReturn: CustomerReturn | null): TicketReturn => ({
  returnId: row.returnId,
  number: row.number,
  openedBy: row.openedBy,
  openedAt: row.openedAt.toISOString(),
  customerReturn,
})

/** Opens customer returns for tickets through the public contract of Sales (ADR-0286). */
export const makeTicketReturns = (
  database: DatabaseService,
  sales: SalesDocumentServiceContract,
  tickets: Tickets,
  { databaseNow, record }: TicketHistory,
): TicketReturns => {
  const linkOf = (tenantId: string, returnId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(ticketReturns)
            .where(and(eq(ticketReturns.tenantId, tenantId), eq(ticketReturns.returnId, returnId))),
        "helpdesk.ticket_return.get",
      )
      .pipe(Effect.map((rows) => rows[0]))

  /** The delivery is one the ticket can be about: same legal entity, and its customer if it names one. */
  const requireDelivery = Effect.fnUntraced(function* (
    caller: Caller,
    ticket: TicketRow,
    deliveryId: string,
  ) {
    const [delivery] = yield* sales.findReferences({
      ...caller,
      type: "sales.delivery",
      ids: [deliveryId],
    })

    // Sales answers for a delivery that is not there.
    if (delivery === undefined) return

    const refuse = (reason: TicketReturnRefused["reason"]) =>
      Effect.fail(
        new TicketReturnRefused({ tenantId: ticket.tenantId, ticketId: ticket.id, reason }),
      )

    if (delivery.legalEntityId !== ticket.legalEntityId) {
      return yield* refuse("other_legal_entity")
    }

    if (ticket.customerId !== null && delivery.partyId !== ticket.customerId) {
      return yield* refuse("other_customer")
    }
  })

  const openCustomerReturn = Effect.fn("HelpdeskService.openCustomerReturn")(function* (
    input: Schema.Codec.Encoded<typeof OpenCustomerReturnInput>,
  ) {
    const { ticketId, ...request } =
      yield* Schema.decodeUnknownEffect(OpenCustomerReturnInput)(input)

    const { principal, tenantId, returnId } = request

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const ticket = yield* tickets.lock(tenantId, ticketId)

        if (!(yield* tickets.works(principal, ticket))) {
          return yield* Effect.fail(new TicketNotFound({ tenantId, ticketId }))
        }

        const opened = yield* linkOf(tenantId, returnId)

        if (opened !== undefined && opened.ticketId !== ticketId) {
          return yield* Effect.fail(
            new TicketReturnRefused({ tenantId, ticketId, reason: "other_ticket" }),
          )
        }

        // A repeated request is answered also after the ticket was resolved.
        if (opened === undefined && !tickets.isUnresolved(ticket.status)) {
          return yield* Effect.fail(
            new TicketInvalidState({ tenantId, ticketId, status: ticket.status }),
          )
        }

        yield* requireDelivery({ principal, tenantId }, ticket, request.deliveryId)
        const customerReturn = yield* sales.requestReturn({ ...request, origin: "customer" })

        if (opened !== undefined) return toReturn(opened, customerReturn)

        const now = yield* databaseNow
        const { number } = customerReturn

        const [link] = yield* database.query(
          (db) =>
            db
              .insert(ticketReturns)
              .values({
                tenantId,
                ticketId,
                returnId,
                number,
                openedBy: principal.userAccountId,
                openedAt: now,
              })
              .returning(),
          "helpdesk.ticket_return.create",
        )

        yield* record(
          [ticket],
          { kind: "return_opened", actor: principal.userAccountId, note: number },
          now,
        )

        return toReturn(link!, customerReturn)
      }),
      "helpdesk.ticket_return.open",
    )
  })

  const listCustomerReturns = Effect.fn("HelpdeskService.listCustomerReturns")(function* (
    input: Schema.Codec.Encoded<typeof ListCustomerReturnsInput>,
  ) {
    const query = yield* Schema.decodeUnknownEffect(ListCustomerReturnsInput)(input)
    const { principal, tenantId } = query
    const ticket = yield* tickets.read(query)

    const links = yield* database.query(
      (db) =>
        db
          .select()
          .from(ticketReturns)
          .where(and(eq(ticketReturns.tenantId, tenantId), eq(ticketReturns.ticketId, ticket.id)))
          .orderBy(asc(ticketReturns.openedAt), asc(ticketReturns.returnId)),
      "helpdesk.ticket_return.list",
    )

    return yield* Effect.forEach(links, (link) =>
      sales.getReturn({ principal, tenantId, returnId: link.returnId }).pipe(
        Effect.catchTags({
          AuthorizationDenied: () => Effect.succeed(null),
          ReturnNotFound: () => Effect.succeed(null),
        }),
        Effect.map((customerReturn) => toReturn(link, customerReturn)),
      ),
    )
  })

  return { openCustomerReturn, listCustomerReturns }
}
