import { and, asc, desc, eq, getColumns, inArray, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  customerReturnLines,
  customerReturnReceiptLines,
  customerReturnReceipts,
  customerReturns,
  customers,
  deliveries,
  deliveryLines,
  deliveryProofLines,
  deliveryProofs,
  orderLines,
  orders,
} from "../../../../db/schema/sales.ts"
import {
  Database,
  type DrizzleTransaction,
  omitUndefined,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { ApprovalService, standsFor } from "../../../../framework/modules/approvals/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
  reachingWarehouses,
} from "../../../../framework/modules/authorization/mod.ts"
import { NumberingService } from "../../../../framework/modules/numbering/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import {
  DeliveryNotFound,
  DeliveryNotProven,
  DeliveryProofConflict,
  DeliveryProofInvalid,
  ReturnApprovalRequired,
  ReturnExceedsDelivery,
  ReturnOfOneOrder,
  ReturnIdInUse,
  ReturnInvalidState,
  ReturnNotFound,
  SalesOrderNotFound,
} from "./errors.ts"
import {
  readDeliveredLines,
  returnableUnits,
  settledUnits,
  unresolvedUnits,
} from "./obligations.ts"
import { anOrderOfDelivery, deliveredOrders } from "./delivery-orders.ts"
import { major, minor } from "./quotation.ts"
import {
  AcceptReturnInput,
  type CustomerReturn,
  type DeliveryProof,
  type OpenReturnWork,
  OpenReturnWorkInput,
  type OrderObligations,
  OrderObligationsInput,
  RecordDeliveryProofInput,
  RecordReturnReceiptInput,
  RequestReturnInput,
  ReturnApprovalSubject,
  ReturnCommandInput,
  ReturnableDeliveriesInput,
  type ReturnableDelivery,
  type ReturnOperations,
  type ReturnReceipt,
} from "./returns-contract.ts"

type Request = Schema.Schema.Type<typeof RequestReturnInput>

type ProofInput = Schema.Schema.Type<typeof RecordDeliveryProofInput>

/** Units that came back per return line. */
const readArrived = async (tx: DrizzleTransaction, tenantId: string, returnIds: string[]) =>
  Map.groupBy(
    returnIds.length === 0
      ? []
      : await tx
          .select({
            returnId: customerReturnReceiptLines.returnId,
            orderLineId: customerReturnReceiptLines.orderLineId,
            quantity: customerReturnReceiptLines.quantity,
          })
          .from(customerReturnReceiptLines)
          .where(
            and(
              eq(customerReturnReceiptLines.tenantId, tenantId),
              inArray(customerReturnReceiptLines.returnId, returnIds),
            ),
          ),
    (row) => `${row.returnId}:${row.orderLineId}`,
  )

const readReturns = async (
  tx: DrizzleTransaction,
  tenantId: string,
  which: { readonly returnId: string } | { readonly orderId: string },
): Promise<ReadonlyArray<CustomerReturn>> => {
  const headers = await tx
    .select({ ...getColumns(customerReturns), currency: orders.currency })
    .from(customerReturns)
    .innerJoin(
      orders,
      and(eq(orders.tenantId, customerReturns.tenantId), eq(orders.id, customerReturns.orderId)),
    )
    .where(
      and(
        eq(customerReturns.tenantId, tenantId),
        "returnId" in which
          ? eq(customerReturns.id, which.returnId)
          : eq(customerReturns.orderId, which.orderId),
      ),
    )
    .orderBy(asc(customerReturns.requestedOn), asc(customerReturns.number))

  const ids = headers.map((header) => header.id)

  if (ids.length === 0) return []

  const lines = await tx
    .select({
      returnId: customerReturnLines.returnId,
      orderLineId: customerReturnLines.orderLineId,
      productId: orderLines.itemId,
      unitPrice: orderLines.unitPrice,
      quantity: customerReturnLines.quantity,
      goodsBack: customerReturnLines.goodsBack,
      resolution: customerReturnLines.resolution,
    })
    .from(customerReturnLines)
    .innerJoin(
      orderLines,
      and(
        eq(orderLines.tenantId, customerReturnLines.tenantId),
        eq(orderLines.id, customerReturnLines.orderLineId),
      ),
    )
    .where(
      and(eq(customerReturnLines.tenantId, tenantId), inArray(customerReturnLines.returnId, ids)),
    )
    .orderBy(asc(customerReturnLines.orderLineId))

  const arrivals = await readArrived(tx, tenantId, ids)
  const byReturn = Map.groupBy(lines, (line) => line.returnId)

  return headers.map((header) => {
    const own = byReturn.get(header.id) ?? []

    const credited = own.reduce(
      (sum, line) =>
        line.resolution === "credit" ? sum + minor(line.unitPrice) * BigInt(line.quantity) : sum,
      0n,
    )

    return {
      id: header.id,
      tenantId,
      number: header.number,
      orderId: header.orderId,
      deliveryId: header.deliveryId,
      legalEntityId: header.legalEntityId,
      origin: header.origin,
      status: header.status,
      requestedOn: header.requestedOn,
      acceptedOn: header.acceptedOn,
      reason: header.reason,
      creditAmount: major(credited),
      currency: header.currency,
      lines: own.map(({ orderLineId, productId, quantity, goodsBack, resolution }) => {
        const arrived = (arrivals.get(`${header.id}:${orderLineId}`) ?? []).reduce(
          (sum, row) => sum + BigInt(row.quantity),
          0n,
        )

        const settled = settledUnits({
          origin: header.origin,
          status: header.status,
          resolution,
          goodsBack,
          quantity: BigInt(quantity),
          arrived,
        })

        return {
          orderLineId,
          productId,
          quantity,
          goodsBack,
          resolution,
          arrived: arrived.toString(),
          settled: settled.toString(),
        }
      }),
    } satisfies CustomerReturn
  })
}

const readProofs = async (
  tx: DrizzleTransaction,
  tenantId: string,
  which: { readonly deliveryId: string } | { readonly orderId: string },
): Promise<ReadonlyArray<DeliveryProof>> => {
  const ofOrder =
    "deliveryId" in which
      ? undefined
      : tx
          .select({ deliveryId: deliveryLines.deliveryId, orderLineId: deliveryLines.orderLineId })
          .from(deliveryLines)
          .where(
            and(eq(deliveryLines.tenantId, tenantId), eq(deliveryLines.orderId, which.orderId)),
          )
          .as("of_order")

  const headers = await tx
    .select()
    .from(deliveryProofs)
    .where(
      and(
        eq(deliveryProofs.tenantId, tenantId),
        "deliveryId" in which
          ? eq(deliveryProofs.deliveryId, which.deliveryId)
          : inArray(
              deliveryProofs.deliveryId,
              tx.select({ deliveryId: ofOrder!.deliveryId }).from(ofOrder!),
            ),
      ),
    )
    .orderBy(asc(deliveryProofs.receivedOn), asc(deliveryProofs.id))

  if (headers.length === 0) return []

  const lines = Map.groupBy(
    await tx
      .select()
      .from(deliveryProofLines)
      .where(
        and(
          eq(deliveryProofLines.tenantId, tenantId),
          inArray(
            deliveryProofLines.proofId,
            headers.map((header) => header.id),
          ),
          // An order shows what was received of its own lines.
          ofOrder === undefined
            ? undefined
            : inArray(
                deliveryProofLines.orderLineId,
                tx.select({ orderLineId: ofOrder.orderLineId }).from(ofOrder),
              ),
        ),
      )
      .orderBy(asc(deliveryProofLines.orderLineId)),
    (line) => line.proofId,
  )

  return headers.map((header) => ({
    id: header.id,
    tenantId,
    orderId: "orderId" in which ? which.orderId : header.orderId,
    deliveryId: header.deliveryId,
    receivedOn: header.receivedOn,
    receivedBy: header.receivedBy,
    evidence: header.evidence,
    note: header.note,
    recordedBy: header.recordedBy,
    lines: (lines.get(header.id) ?? []).map(({ orderLineId, delivered, received, reason }) => ({
      orderLineId,
      delivered,
      received,
      reason,
    })),
  }))
}

/** The proof of a delivery that says the same: a retry, not a second proof. */
const sameProof = (recorded: DeliveryProof, asked: ProofInput) => {
  const differences = new Map(asked.differences.map((line) => [line.orderLineId, line.received]))

  return (
    (asked.proofId === undefined || asked.proofId === recorded.id) &&
    recorded.receivedOn === asked.receivedOn &&
    recorded.receivedBy === asked.receivedBy &&
    recorded.lines.every(
      (line) => line.received === (differences.get(line.orderLineId) ?? line.delivered),
    )
  )
}

const sameReturn = (recorded: CustomerReturn, asked: Request) => {
  const lines = new Map(asked.lines.map((line) => [line.orderLineId, line]))

  return (
    recorded.deliveryId === asked.deliveryId &&
    recorded.origin === asked.origin &&
    recorded.lines.length === asked.lines.length &&
    recorded.lines.every((line) => {
      const other = lines.get(line.orderLineId)

      return (
        other?.quantity === line.quantity &&
        other.goodsBack === line.goodsBack &&
        other.resolution === line.resolution
      )
    })
  )
}

/** What the policy decides about, which the approval has to stand for (SAL-RET-2). */
const factsOf = ({ legalEntityId, creditAmount, currency, lines }: CustomerReturn) => ({
  legalEntityId,
  amount: creditAmount,
  currency,
  measures: {
    credit_without_goods: lines.some((line) => line.resolution === "credit" && !line.goodsBack)
      ? "yes"
      : "no",
  },
})

/** Proofs of delivery and customer returns; every command locks the order first. */
export const makeReturnOperations = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const approvals = yield* ApprovalService
  const numbering = yield* NumberingService
  const reaching = reachingCommand(authorization)
  const reachingSites = reachingWarehouses(authorization)

  /** Holds the order, so that no delivery, proof, return, or receipt of it changes meanwhile. */
  const lockOrder = (tx: DrizzleTransaction, tenantId: string, orderId: string) =>
    tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
      .for("update")

  const lockDelivery = Effect.fnUntraced(function* (tenantId: string, deliveryId: string) {
    const found = yield* database.transaction(async (tx) => {
      const [header] = await tx
        .select()
        .from(deliveries)
        .where(and(eq(deliveries.tenantId, tenantId), eq(deliveries.id, deliveryId)))

      if (header === undefined) return undefined

      const ofDelivery = await tx
        .selectDistinct({ orderId: deliveryLines.orderId })
        .from(deliveryLines)
        .where(and(eq(deliveryLines.tenantId, tenantId), eq(deliveryLines.deliveryId, deliveryId)))
        // One order of locking for everybody who holds several orders.
        .orderBy(asc(deliveryLines.orderId))

      const orderIds = ofDelivery.map((row) => row.orderId)

      for (const orderId of orderIds) await lockOrder(tx, tenantId, orderId)

      return {
        header,
        lines: (await readDeliveredLines(tx, tenantId, orderIds)).filter(
          (line) => line.deliveryId === deliveryId,
        ),
      }
    }, "sales.delivery.lock")

    return found ?? (yield* Effect.fail(new DeliveryNotFound({ tenantId, deliveryId })))
  })

  const loadReturn = Effect.fnUntraced(function* (
    tenantId: string,
    returnId: string,
    lock: boolean,
  ) {
    const found = yield* database.transaction(async (tx) => {
      if (lock) {
        const [header] = await tx
          .select({ orderId: customerReturns.orderId })
          .from(customerReturns)
          .where(and(eq(customerReturns.tenantId, tenantId), eq(customerReturns.id, returnId)))

        if (header !== undefined) await lockOrder(tx, tenantId, header.orderId)
      }

      return (await readReturns(tx, tenantId, { returnId }))[0]
    }, "sales.customer_return.load")

    return found ?? (yield* Effect.fail(new ReturnNotFound({ tenantId, returnId })))
  })

  /** Why the proof does not fit its delivery, if it does not (SAL-POD-1). */
  const proofProblem = (
    { differences, receivedOn }: ProofInput,
    deliveryDate: string,
    lines: Effect.Success<ReturnType<typeof lockDelivery>>["lines"],
  ) => {
    if (receivedOn < deliveryDate) return "goods are not received before they are delivered"
    const byLine = new Map(lines.map((line) => [line.orderLineId, line]))

    for (const { orderLineId, received } of differences) {
      const line = byLine.get(orderLineId)

      if (line === undefined) return "the delivery does not have this order line"

      if (BigInt(received) >= line.delivered) return "a difference is less than what was delivered"

      // Returned units were received, so the proof cannot say otherwise.
      if (BigInt(received) < line.delivered - returnableUnits(line)) {
        return "the customer has returned more than this"
      }
    }

    return undefined
  }

  const recordDeliveryProof = Effect.fn("SalesDocumentService.recordDeliveryProof")(function* (
    input: Schema.Codec.Encoded<typeof RecordDeliveryProofInput>,
  ) {
    const { decoded, require } = yield* reachingSites(
      RecordDeliveryProofInput,
      SalesCapabilities.deliveryProofRecord,
    )(input)

    const { principal, tenantId, deliveryId, differences } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { header, lines } = yield* lockDelivery(tenantId, deliveryId)
        yield* require({ id: header.warehouseId, legalEntityId: header.legalEntityId })

        const [recorded] = yield* database.transaction(
          (tx) => readProofs(tx, tenantId, { deliveryId }),
          "sales.delivery_proof.recorded",
        )

        if (recorded !== undefined) {
          return sameProof(recorded, decoded)
            ? recorded
            : yield* Effect.fail(new DeliveryProofConflict({ tenantId, deliveryId }))
        }

        const problem = proofProblem(decoded, header.deliveryDate, lines)

        if (problem !== undefined) {
          return yield* Effect.fail(
            new DeliveryProofInvalid({ tenantId, deliveryId, reason: problem }),
          )
        }

        const missed = new Map(differences.map((line) => [line.orderLineId, line]))
        const id = decoded.proofId ?? uuidv7()

        return yield* database.transaction(async (tx) => {
          await tx.insert(deliveryProofs).values({
            id,
            tenantId,
            orderId: header.orderId,
            deliveryId,
            receivedOn: decoded.receivedOn,
            receivedBy: decoded.receivedBy,
            recordedBy: principal.userAccountId,
            ...omitUndefined({ evidence: decoded.evidence, note: decoded.note }),
          })
          await tx.insert(deliveryProofLines).values(
            lines.map(({ orderLineId, delivered }) => ({
              tenantId,
              proofId: id,
              deliveryId,
              orderLineId,
              delivered: delivered.toString(),
              received: missed.get(orderLineId)?.received ?? delivered.toString(),
              reason: missed.get(orderLineId)?.reason ?? null,
            })),
          )

          return (await readProofs(tx, tenantId, { deliveryId }))[0]!
        }, "sales.delivery_proof.insert")
      }),
      "sales.delivery_proof.record",
    )
  })

  /** Refuses a return whose approval does not stand for exactly its credit (SAL-RET-2). */
  const awaitedApproval = Effect.fnUntraced(function* (
    principal: Request["principal"],
    asked: CustomerReturn,
  ) {
    const { subjectType } = ReturnApprovalSubject
    const scope = { principal, tenantId: asked.tenantId }
    const facts = factsOf(asked)

    if (!(yield* approvals.isRequired({ ...scope, subjectType, ...facts }))) return undefined
    const subject = { subjectType, subjectId: asked.id }

    const request =
      (yield* approvals.getForSubject({ ...scope, ...subject })) ??
      (yield* approvals.submit({
        ...scope,
        ...subject,
        ...facts,
        reason: `${asked.number}: ${asked.reason}`,
      }))

    if (request.status !== "approved" || !standsFor(request, facts)) return request.status

    // The caller accepts the return in this transaction, and nobody takes the approval back after that.
    return (yield* approvals.useDecision({ ...scope, requestId: request.id }))
      ? undefined
      : "pending"
  })

  const setStatus = (
    { tenantId, id }: Pick<CustomerReturn, "tenantId" | "id">,
    set: Partial<typeof customerReturns.$inferInsert> & {
      readonly status: CustomerReturn["status"]
    },
  ) =>
    database.transaction(async (tx) => {
      await tx
        .update(customerReturns)
        .set({ ...set, updatedAt: new Date() })
        .where(and(eq(customerReturns.tenantId, tenantId), eq(customerReturns.id, id)))

      return (await readReturns(tx, tenantId, { returnId: id }))[0]!
    }, "sales.customer_return.status")

  /** The first line that asks for more units than there are to decide about (SAL-RET-1). */
  const overclaimed = (
    asked: Request,
    lines: Effect.Success<ReturnType<typeof lockDelivery>>["lines"],
  ) => {
    const byLine = new Map(lines.map((line) => [line.orderLineId, line]))
    const availableOf = asked.origin === "customer" ? returnableUnits : unresolvedUnits

    for (const { orderLineId, quantity } of asked.lines) {
      const line = byLine.get(orderLineId)
      const available = line === undefined ? 0n : availableOf(line)

      if (BigInt(quantity) > available) {
        return { orderLineId, available: available.toString(), requested: quantity }
      }
    }

    return undefined
  }

  /** Whether what is asked can only be known from a proof that is not there. */
  const needsProof = Effect.fnUntraced(function* (
    asked: Request,
    orderId: string,
    lines: Effect.Success<ReturnType<typeof lockDelivery>>["lines"],
  ) {
    if (lines.every((line) => line.received !== null)) return false

    if (asked.origin === "difference") return true

    const [order] = yield* database.query(
      (db) =>
        db
          .select({ basis: orders.invoiceBasis })
          .from(orders)
          .where(and(eq(orders.tenantId, asked.tenantId), eq(orders.id, orderId))),
      "sales.order.invoice_basis",
    )

    return order?.basis === "proof"
  })

  const recordReturn = Effect.fnUntraced(function* (
    asked: Request,
    header: typeof deliveries.$inferSelect,
    orderId: string,
  ) {
    const { principal, tenantId, deliveryId } = asked
    const id = asked.returnId ?? uuidv7()

    const allocated = yield* numbering
      .allocate({
        tenantId,
        scopeId: header.legalEntityId,
        documentType: "sales.customer_return",
        documentId: id,
        documentDate: asked.requestedOn,
        prefix: "RET/",
      })
      .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

    return yield* database.transaction(async (tx) => {
      await tx.insert(customerReturns).values({
        id,
        tenantId,
        orderId,
        deliveryId,
        legalEntityId: header.legalEntityId,
        number: allocated.number,
        origin: asked.origin,
        requestedOn: asked.requestedOn,
        reason: asked.reason,
        requestedBy: principal.userAccountId,
      })
      await tx
        .insert(customerReturnLines)
        .values(asked.lines.map((line) => ({ tenantId, returnId: id, deliveryId, ...line })))

      return (await readReturns(tx, tenantId, { returnId: id }))[0]!
    }, "sales.customer_return.insert")
  })

  const requestReturn = Effect.fn("SalesDocumentService.requestReturn")(function* (
    input: Schema.Codec.Encoded<typeof RequestReturnInput>,
  ) {
    const { decoded, require } = yield* reaching(
      RequestReturnInput,
      SalesCapabilities.customerReturnRequest,
    )(input)

    const { principal, tenantId, deliveryId, returnId } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { header, lines } = yield* lockDelivery(tenantId, deliveryId)
        yield* require(header.legalEntityId)

        if (returnId !== undefined) {
          const [recorded] = yield* database.transaction(
            (tx) => readReturns(tx, tenantId, { returnId }),
            "sales.customer_return.recorded",
          )

          if (recorded !== undefined) {
            return sameReturn(recorded, decoded)
              ? recorded
              : yield* Effect.fail(new ReturnIdInUse({ tenantId, id: returnId }))
          }
        }

        const asked = new Set(decoded.lines.map((line) => line.orderLineId))
        const own = lines.filter((line) => asked.has(line.orderLineId))
        const orderId = (own[0] ?? lines[0]!).orderId

        // What a return credits, replaces, and asks approval for is a matter of one order.
        if (own.some((line) => line.orderId !== orderId)) {
          return yield* Effect.fail(new ReturnOfOneOrder({ tenantId, deliveryId }))
        }

        if (yield* needsProof(decoded, orderId, lines)) {
          return yield* Effect.fail(new DeliveryNotProven({ tenantId, deliveryId }))
        }

        const excess = overclaimed(decoded, lines)

        if (excess !== undefined) {
          return yield* Effect.fail(new ReturnExceedsDelivery({ tenantId, ...excess }))
        }

        const requested = yield* recordReturn(decoded, header, orderId)

        return (yield* awaitedApproval(principal, requested)) === undefined
          ? yield* setStatus(requested, {
              status: "accepted",
              acceptedBy: principal.userAccountId,
              acceptedOn: decoded.requestedOn,
            })
          : requested
      }),
      "sales.customer_return.request",
    )
  })

  /** Runs a step of a return that is in one of these states, with the order locked. */
  const step = <E, R>(
    { tenantId, returnId }: { readonly tenantId: string; readonly returnId: string },
    require: (legalEntityId: string) => Effect.Effect<void, E, R>,
    from: ReadonlyArray<CustomerReturn["status"]>,
  ) =>
    Effect.gen(function* () {
      const current = yield* loadReturn(tenantId, returnId, true)
      yield* require(current.legalEntityId)

      return from.includes(current.status)
        ? current
        : yield* Effect.fail(new ReturnInvalidState({ tenantId, returnId, status: current.status }))
    })

  const acceptReturn = Effect.fn("SalesDocumentService.acceptReturn")(function* (
    input: Schema.Codec.Encoded<typeof AcceptReturnInput>,
  ) {
    const { decoded, require } = yield* reaching(
      AcceptReturnInput,
      SalesCapabilities.customerReturnRequest,
    )(input)

    const { principal, tenantId, returnId, today } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const current = yield* step(decoded, require, ["requested", "accepted"])

        if (current.status === "accepted") return current
        const waits = yield* awaitedApproval(principal, current)

        if (waits !== undefined) {
          return yield* Effect.fail(
            new ReturnApprovalRequired({ tenantId, returnId, status: waits }),
          )
        }

        return yield* setStatus(current, {
          status: "accepted",
          acceptedBy: principal.userAccountId,
          acceptedOn: today,
        })
      }),
      "sales.customer_return.accept",
    )
  })

  const ending = (from: "requested" | "accepted", to: "cancelled" | "closed") =>
    Effect.fnUntraced(function* (input: Schema.Codec.Encoded<typeof ReturnCommandInput>) {
      const { decoded, require } = yield* reaching(
        ReturnCommandInput,
        SalesCapabilities.customerReturnRequest,
      )(input)

      return yield* database.withTransaction(
        Effect.gen(function* () {
          const current = yield* step(decoded, require, [from, to])

          return current.status === to ? current : yield* setStatus(current, { status: to })
        }),
        `sales.customer_return.${to}`,
      )
    })

  const getReturn = Effect.fn("SalesDocumentService.getReturn")(function* (
    input: Schema.Codec.Encoded<typeof ReturnCommandInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ReturnCommandInput,
      SalesCapabilities.orderRead,
    )(input)

    const found = yield* loadReturn(decoded.tenantId, decoded.returnId, false)
    yield* require(found.legalEntityId)

    return found
  })

  /** A recorded receipt, with what had come back of each delivered line before it. */
  const readReceipt = async (
    tx: DrizzleTransaction,
    tenantId: string,
    receiptId: string,
  ): Promise<ReturnReceipt | undefined> => {
    const [header] = await tx
      .select({
        id: customerReturnReceipts.id,
        returnId: customerReturnReceipts.returnId,
        warehouseId: customerReturnReceipts.warehouseId,
        receivedOn: customerReturnReceipts.receivedOn,
        deliveryId: customerReturns.deliveryId,
        legalEntityId: customerReturns.legalEntityId,
      })
      .from(customerReturnReceipts)
      .innerJoin(
        customerReturns,
        and(
          eq(customerReturns.tenantId, customerReturnReceipts.tenantId),
          eq(customerReturns.id, customerReturnReceipts.returnId),
        ),
      )
      .where(
        and(
          eq(customerReturnReceipts.tenantId, tenantId),
          eq(customerReturnReceipts.id, receiptId),
        ),
      )

    if (header === undefined) return undefined

    // The ids of receipts are chosen by callers, so the order of recording is their time.
    const before = sql<string>`coalesce((
      select sum(earlier.quantity)
      from ${customerReturnReceiptLines} earlier
      join ${orderLines} earlier_line
        on earlier_line.tenant_id = earlier.tenant_id and earlier_line.id = earlier.order_line_id
      join ${customerReturnReceipts} receipt
        on receipt.tenant_id = earlier.tenant_id and receipt.id = earlier.receipt_id
      join ${customerReturns} other
        on other.tenant_id = earlier.tenant_id and other.id = earlier.return_id
      where earlier.tenant_id = ${tenantId}
        and other.delivery_id = ${header.deliveryId}
        and earlier_line.item_id = ${orderLines.itemId}
        and receipt.created_at < (
          select mine.created_at from ${customerReturnReceipts} mine
          where mine.tenant_id = ${tenantId} and mine.id = ${receiptId}
        )
    ), 0)::text`

    const lines = await tx
      .select({
        orderLineId: customerReturnReceiptLines.orderLineId,
        productId: orderLines.itemId,
        quantity: customerReturnReceiptLines.quantity,
        returnedBefore: before,
      })
      .from(customerReturnReceiptLines)
      .innerJoin(
        orderLines,
        and(
          eq(orderLines.tenantId, customerReturnReceiptLines.tenantId),
          eq(orderLines.id, customerReturnReceiptLines.orderLineId),
        ),
      )
      .where(
        and(
          eq(customerReturnReceiptLines.tenantId, tenantId),
          eq(customerReturnReceiptLines.receiptId, receiptId),
        ),
      )
      .orderBy(asc(customerReturnReceiptLines.orderLineId))

    return { ...header, tenantId, lines }
  }

  const recordReturnReceipt = Effect.fn("SalesDocumentService.recordReturnReceipt")(function* (
    input: Schema.Codec.Encoded<typeof RecordReturnReceiptInput>,
  ) {
    const { decoded, require } = yield* reachingSites(
      RecordReturnReceiptInput,
      SalesCapabilities.customerReturnReceive,
    )(input)

    const { principal, tenantId, returnId, receiptId, warehouseId, receivedOn, lines } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const current = yield* step(
          decoded,
          (legalEntityId) => require({ id: warehouseId, legalEntityId }),
          ["accepted", "closed"],
        )

        const recorded = yield* database.transaction(
          (tx) => readReceipt(tx, tenantId, receiptId),
          "sales.customer_return.receipt",
        )

        if (recorded !== undefined) {
          return recorded.returnId === returnId && recorded.warehouseId === warehouseId
            ? recorded
            : yield* Effect.fail(new ReturnIdInUse({ tenantId, id: receiptId }))
        }

        if (current.status === "closed") {
          return yield* Effect.fail(
            new ReturnInvalidState({ tenantId, returnId, status: current.status }),
          )
        }

        const expected = new Map(
          current.lines.map((line) => [
            line.orderLineId,
            line.goodsBack ? BigInt(line.quantity) - BigInt(line.arrived) : 0n,
          ]),
        )

        for (const { orderLineId, quantity } of lines) {
          const available = expected.get(orderLineId) ?? 0n

          if (BigInt(quantity) > available) {
            return yield* Effect.fail(
              new ReturnExceedsDelivery({
                tenantId,
                orderLineId,
                available: available.toString(),
                requested: quantity,
              }),
            )
          }
        }

        return yield* database.transaction(async (tx) => {
          await tx.insert(customerReturnReceipts).values({
            id: receiptId,
            tenantId,
            returnId,
            warehouseId,
            receivedOn,
            receivedBy: principal.userAccountId,
            // Not the start of the transaction, which waited for the order: receipts have an order.
            createdAt: sql`clock_timestamp()`,
          })
          await tx
            .insert(customerReturnReceiptLines)
            .values(lines.map((line) => ({ tenantId, receiptId, returnId, ...line })))

          return (await readReceipt(tx, tenantId, receiptId))!
        }, "sales.customer_return.receipt.insert")
      }),
      "sales.customer_return.receive",
    )
  })

  const getObligations = Effect.fn("SalesDocumentService.getObligations")(function* (
    input: Schema.Codec.Encoded<typeof OrderObligationsInput>,
  ) {
    const { decoded, wholeTenant, require } = yield* reaching(
      OrderObligationsInput,
      SalesCapabilities.orderRead,
    )(input)

    const { tenantId, orderId } = decoded

    const read = yield* database.transaction(async (tx) => {
      const [order] = await tx
        .select({ basis: orders.invoiceBasis, legalEntityId: orders.legalEntityId })
        .from(orders)
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))

      if (order === undefined) return undefined

      return {
        order,
        lines: await readDeliveredLines(tx, tenantId, [orderId]),
        proofs: await readProofs(tx, tenantId, { orderId }),
        returns: await readReturns(tx, tenantId, { orderId }),
      }
    }, "sales.order.obligations")

    if (read === undefined) {
      return yield* Effect.fail(new SalesOrderNotFound({ tenantId, orderId }))
    }

    if (!wholeTenant) yield* require(read.order.legalEntityId)

    return {
      orderId,
      invoiceBasis: read.order.basis,
      lines: read.lines.map((line) => ({
        deliveryId: line.deliveryId,
        orderLineId: line.orderLineId,
        delivered: line.delivered.toString(),
        received: line.received?.toString() ?? null,
        unresolved: unresolvedUnits(line).toString(),
        returnable: returnableUnits(line).toString(),
      })),
      proofs: read.proofs,
      returns: read.returns,
    } satisfies OrderObligations
  })

  const listOpenReturnWork = Effect.fn("SalesDocumentService.listOpenReturnWork")(function* (
    input: Schema.Codec.Encoded<typeof OpenReturnWorkInput>,
  ) {
    const { decoded, require } = yield* reaching(
      OpenReturnWorkInput,
      SalesCapabilities.orderRead,
    )(input)

    const { tenantId, legalEntityId } = decoded
    yield* require(legalEntityId)

    return yield* database.transaction(async (tx) => {
      const waiting = await openReturns(tx, tenantId, legalEntityId)

      const missed = await tx
        .selectDistinct({ orderId: deliveryLines.orderId })
        .from(deliveryProofLines)
        .innerJoin(
          deliveryLines,
          and(
            eq(deliveryLines.tenantId, deliveryProofLines.tenantId),
            eq(deliveryLines.deliveryId, deliveryProofLines.deliveryId),
            eq(deliveryLines.orderLineId, deliveryProofLines.orderLineId),
          ),
        )
        .innerJoin(
          deliveries,
          and(
            eq(deliveries.tenantId, deliveryProofLines.tenantId),
            eq(deliveries.id, deliveryProofLines.deliveryId),
          ),
        )
        .where(
          and(
            eq(deliveryProofLines.tenantId, tenantId),
            eq(deliveries.legalEntityId, legalEntityId),
            // Units a decided return already covers are not open.
            sql`${deliveryProofLines.delivered} - ${deliveryProofLines.received} > coalesce((
              select sum(${customerReturnLines.quantity}) from ${customerReturnLines}
              join ${customerReturns} on ${customerReturns.tenantId} = ${customerReturnLines.tenantId}
                and ${customerReturns.id} = ${customerReturnLines.returnId}
              where ${customerReturnLines.tenantId} = ${deliveryProofLines.tenantId}
                and ${customerReturnLines.deliveryId} = ${deliveryProofLines.deliveryId}
                and ${customerReturnLines.orderLineId} = ${deliveryProofLines.orderLineId}
                and ${customerReturns.origin} = 'difference'
                and ${customerReturns.status} in ('requested', 'accepted')
            ), 0)`,
          ),
        )

      const orderIds = missed.map((row) => row.orderId)

      const byDelivery = Map.groupBy(
        await readDeliveredLines(tx, tenantId, orderIds),
        (line) => `${line.deliveryId}:${line.orderId}`,
      )

      const proven = byDelivery.size === 0 ? [] : await provenDeliveries(tx, tenantId, orderIds)

      return {
        differences: proven.flatMap((delivery) => {
          const unresolved = (
            byDelivery.get(`${delivery.deliveryId}:${delivery.orderId}`) ?? []
          ).reduce((sum, line) => sum + unresolvedUnits(line), 0n)

          return unresolved > 0n ? [{ ...delivery, unresolved: unresolved.toString() }] : []
        }),
        returns: waiting,
      } satisfies OpenReturnWork
    }, "sales.customer_return.open_work")
  })

  const listReturnableDeliveries = Effect.fn("SalesDocumentService.listReturnableDeliveries")(
    function* (input: Schema.Codec.Encoded<typeof ReturnableDeliveriesInput>) {
      const { decoded, require } = yield* reaching(
        ReturnableDeliveriesInput,
        SalesCapabilities.orderRead,
      )(input)

      const { tenantId, legalEntityId, partyId, number } = decoded
      yield* require(legalEntityId)

      return yield* database.transaction(async (tx) => {
        const found = await tx
          .select({
            deliveryId: deliveries.id,
            number: deliveries.number,
            deliveryDate: deliveries.deliveryDate,
          })
          .from(deliveries)
          .innerJoin(orders, and(eq(orders.tenantId, deliveries.tenantId), anOrderOfDelivery))
          .innerJoin(
            customers,
            and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
          )
          .where(
            and(
              eq(deliveries.tenantId, tenantId),
              eq(deliveries.legalEntityId, legalEntityId),
              eq(customers.partyId, partyId),
              // Not a pattern: a percent sign in the text is a percent sign.
              number === undefined
                ? undefined
                : sql`strpos(lower(${deliveries.number}), lower(${number})) > 0`,
            ),
          )
          .orderBy(desc(deliveries.deliveryDate), desc(deliveries.number))
          .limit(20)

        if (found.length === 0) return []

        const ofDeliveries = await tx
          .selectDistinct({ orderId: deliveryLines.orderId })
          .from(deliveryLines)
          .where(
            and(
              eq(deliveryLines.tenantId, tenantId),
              inArray(
                deliveryLines.deliveryId,
                found.map((delivery) => delivery.deliveryId),
              ),
            ),
          )

        const orderIds = ofDeliveries.map((row) => row.orderId)

        const products = new Map(
          (
            await tx
              .select({ id: orderLines.id, productId: orderLines.itemId })
              .from(orderLines)
              .where(and(eq(orderLines.tenantId, tenantId), inArray(orderLines.orderId, orderIds)))
          ).map((line) => [line.id, line.productId]),
        )

        const byDelivery = Map.groupBy(
          await readDeliveredLines(tx, tenantId, orderIds),
          (line) => line.deliveryId,
        )

        return found.map((delivery): ReturnableDelivery => ({
          ...delivery,
          lines: (byDelivery.get(delivery.deliveryId) ?? []).map((line) => ({
            orderId: line.orderId,
            orderLineId: line.orderLineId,
            productId: products.get(line.orderLineId)!,
            delivered: line.delivered.toString(),
            returnable: returnableUnits(line).toString(),
          })),
        }))
      }, "sales.delivery.returnable")
    },
  )

  return {
    recordDeliveryProof,
    requestReturn,
    acceptReturn,
    cancelReturn: ending("requested", "cancelled"),
    closeReturn: ending("accepted", "closed"),
    getReturn,
    recordReturnReceipt,
    getObligations,
    listOpenReturnWork,
    listReturnableDeliveries,
  } satisfies ReturnOperations
})

/** The returns that wait for a decision or for goods, of these orders or of a legal entity, the oldest first. */
export const openReturns = async (
  tx: DrizzleTransaction,
  tenantId: string,
  legalEntityId: string,
  orderIds?: ReadonlyArray<string>,
): Promise<OpenReturnWork["returns"]> => {
  const waiting = await tx
    .select({
      returnId: customerReturns.id,
      number: customerReturns.number,
      orderId: customerReturns.orderId,
      requestedOn: customerReturns.requestedOn,
      status: customerReturns.status,
    })
    .from(customerReturns)
    .where(
      and(
        eq(customerReturns.tenantId, tenantId),
        eq(customerReturns.legalEntityId, legalEntityId),
        orderIds === undefined ? undefined : inArray(customerReturns.orderId, [...orderIds]),
        inArray(customerReturns.status, ["requested", "accepted"]),
        sql`(${customerReturns.status} = 'requested' or exists (
          select 1 from ${customerReturnLines}
          where ${customerReturnLines.tenantId} = ${customerReturns.tenantId}
            and ${customerReturnLines.returnId} = ${customerReturns.id}
            and ${customerReturnLines.goodsBack}
            and ${customerReturnLines.quantity} > coalesce((
              select sum(${customerReturnReceiptLines.quantity})
              from ${customerReturnReceiptLines}
              where ${customerReturnReceiptLines.tenantId} = ${customerReturnLines.tenantId}
                and ${customerReturnReceiptLines.returnId} = ${customerReturnLines.returnId}
                and ${customerReturnReceiptLines.orderLineId} = ${customerReturnLines.orderLineId}
            ), 0)
        ))`,
      ),
    )
    // Not cut: a detector resolves what is not in the list (ADR-0211).
    .orderBy(asc(customerReturns.requestedOn), asc(customerReturns.id))

  return waiting.map(({ status, ...row }) => ({
    ...row,
    waitsFor: status === "requested" ? ("decision" as const) : ("goods" as const),
  }))
}

/** The proven deliveries of these orders, once for each of the orders that a delivery carried. */
const provenDeliveries = (tx: DrizzleTransaction, tenantId: string, orderIds: string[]) => {
  const ofDelivery = deliveredOrders(tx)

  return tx
    .select({
      orderId: ofDelivery.orderId,
      deliveryId: deliveryProofs.deliveryId,
      deliveryNumber: deliveries.number,
      receivedOn: deliveryProofs.receivedOn,
    })
    .from(deliveryProofs)
    .innerJoin(
      deliveries,
      and(
        eq(deliveries.tenantId, deliveryProofs.tenantId),
        eq(deliveries.id, deliveryProofs.deliveryId),
      ),
    )
    .innerJoin(
      ofDelivery,
      and(
        eq(ofDelivery.tenantId, deliveryProofs.tenantId),
        eq(ofDelivery.deliveryId, deliveryProofs.deliveryId),
      ),
    )
    .where(and(eq(deliveryProofs.tenantId, tenantId), inArray(ofDelivery.orderId, orderIds)))
    .orderBy(asc(deliveryProofs.receivedOn), asc(deliveryProofs.id), asc(ofDelivery.orderId))
}
