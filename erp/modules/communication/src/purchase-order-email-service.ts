import { and, asc, eq } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { purchaseOrderMessages } from "../../../../db/schema/communication.ts"
import {
  Database,
  DatabaseFailure,
  isSmtpAsciiMailbox,
  sha256Hex,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { AuthService } from "../../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { PartyCapabilities, PartyContactService } from "../../party/mod.ts"
import { ProcessCommunicationJobTypes } from "../../process/mod.ts"
import { ProcurementService, PurchaseDocumentService } from "../../procurement/mod.ts"
import { CommunicationAttemptLog } from "./attempt-log.ts"
import { CommunicationCapabilities } from "./capabilities.ts"
import { makeEmailDelivery } from "./email-delivery.ts"
import {
  CommunicationNotFound,
  PurchaseOrderEmailChanged,
  PurchaseOrderEmailIdInUse,
  PurchaseOrderEmailInProgress,
  PurchaseOrderEmailUnconfirmed,
  PurchaseOrderNotSendable,
  SupplierContactUnavailable,
} from "./errors.ts"
import {
  ListPurchaseOrderEmailsInput,
  PreviewPurchaseOrderEmailInput,
  PurchaseOrderEmail,
  SendPurchaseOrderEmailInput,
} from "./purchase-order-email-contract.ts"
import { purchaseOrderEmail } from "./purchase-order-email.ts"

type Row = typeof purchaseOrderMessages.$inferSelect

type Reviewed = Schema.Schema.Type<typeof PreviewPurchaseOrderEmailInput>

type Requested = Schema.Schema.Type<typeof SendPurchaseOrderEmailInput>

/** Whether a stored e-mail is what this request asks for, so that a repeated one returns it. */
const isSameRequest = (stored: Row, request: Requested) =>
  stored.purchaseOrderId === request.purchaseOrderId &&
  stored.contactId === request.contactId &&
  stored.contentHash === request.previewedContentHash &&
  stored.resendOf === (request.resend?.emailId ?? null) &&
  stored.resendReason === (request.resend?.reason ?? null)

const undecodable = (cause: Schema.SchemaError) =>
  new DatabaseFailure({ operation: "communication.purchase_order.decode", cause })

/**
 * Sends a confirmed purchase order to a contact of its supplier (ADR-0189). A person reviews the
 * e-mail first; a send stores exactly what was reviewed, and a worker delivers it.
 */
export const makePurchaseOrderEmailService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const auth = yield* AuthService
  const procurement = yield* ProcurementService
  const orders = yield* PurchaseDocumentService
  const contacts = yield* PartyContactService
  const attempts = yield* CommunicationAttemptLog

  const messageKey = (tenantId: string, id: string) =>
    and(eq(purchaseOrderMessages.tenantId, tenantId), eq(purchaseOrderMessages.id, id))

  const delivery = yield* makeEmailDelivery({
    jobType: ProcessCommunicationJobTypes.purchaseOrderSend,
    fencePrefix: "communication.purchase_order",
    lock: (tenantId, id) =>
      database
        .query(
          (db) =>
            db.select().from(purchaseOrderMessages).where(messageKey(tenantId, id)).for("update"),
          "communication.purchase_order.lock",
        )
        .pipe(
          Effect.map(([row]) => (row === undefined ? undefined : { ...row, due: row.createdAt })),
        ),
    // The order can be cancelled while its e-mail waits for the next attempt.
    recheck: (email, principal) =>
      Effect.gen(function* () {
        const { tenantId, id } = email

        const [message] = yield* database.query(
          (db) =>
            db
              .select({ purchaseOrderId: purchaseOrderMessages.purchaseOrderId })
              .from(purchaseOrderMessages)
              .where(messageKey(tenantId, id)),
          "communication.purchase_order.order",
        )

        const { status } = yield* procurement.getPurchaseOrder({ principal, tenantId, ...message! })

        return status === "confirmed"
          ? { email }
          : ({ ends: { status: "failed", reason: "order-not-confirmed" } } as const)
      }),
    change: (tenantId, id, next) =>
      database
        .query(
          (db) => db.update(purchaseOrderMessages).set(next).where(messageKey(tenantId, id)),
          "communication.purchase_order.change",
        )
        .pipe(Effect.asVoid),
  })

  /** The e-mail as it would be sent now. Procurement and Party check who may read their part. */
  const render = Effect.fnUntraced(function* (input: Reviewed) {
    const { principal, tenantId, purchaseOrderId, contactId } = input
    const order = { principal, tenantId, purchaseOrderId }
    const { partyId, status } = yield* orders.getMatching(order)

    if (status !== "confirmed") {
      return yield* Effect.fail(new PurchaseOrderNotSendable({ purchaseOrderId }))
    }

    const printed = yield* orders.printPurchaseOrder(order).pipe(
      // Only a layout chosen for one print can be refused, and none is chosen here.
      Effect.catchTags({ PrintLayoutNotFound: Effect.die, PrintLayoutRefused: Effect.die }),
    )

    if (printed.source !== "snapshot") {
      return yield* Effect.fail(new PurchaseOrderNotSendable({ purchaseOrderId }))
    }

    const book = yield* contacts.getContactBook({ principal, tenantId, partyId })
    const to = book.contacts.find((contact) => contact.id === contactId)?.email ?? null

    if (to === null || !isSmtpAsciiMailbox(to)) {
      return yield* Effect.fail(new SupplierContactUnavailable({ purchaseOrderId, contactId }))
    }

    const day = yield* auth.currentTenantDay(tenantId)
    const content = purchaseOrderEmail(printed, day?.timeZone ?? "UTC")

    const contentHash = yield* sha256Hex(
      JSON.stringify([purchaseOrderId, contactId, to, content.subject, content.html, content.text]),
    )

    return { purchaseOrderId, contactId, to, ...content, contentHash }
  })

  const preview = Effect.fn("PurchaseOrderEmailService.preview")(function* (
    input: Schema.Codec.Encoded<typeof PreviewPurchaseOrderEmailInput>,
  ) {
    const decoded = yield* authorized(
      PreviewPurchaseOrderEmailInput,
      CommunicationCapabilities.communicationRead,
    )(input)

    // Printing an order that kept no snapshot records an unofficial copy; a refusal undoes that.
    return yield* database.withTransaction(
      render(decoded),
      "communication.purchase_order.preview_transaction",
    )
  })

  const present = Effect.fnUntraced(function* (row: Row) {
    return yield* Schema.decodeUnknownEffect(PurchaseOrderEmail)({
      emailId: row.id,
      tenantId: row.tenantId,
      purchaseOrderId: row.purchaseOrderId,
      contactId: row.contactId,
      to: row.recipientAddress,
      subject: row.subject,
      status: row.status,
      reason: row.reason,
      resend: row.resendOf === null ? null : { emailId: row.resendOf, reason: row.resendReason },
      requestedBy: row.requestedBy,
      requestedAt: row.createdAt.toISOString(),
      attempts: yield* attempts.list(row.tenantId, row.id),
    }).pipe(Effect.mapError(undecodable))
  })

  const ofOrder = (tenantId: string, purchaseOrderId: string) =>
    database.query(
      (db) =>
        db
          .select()
          .from(purchaseOrderMessages)
          .where(
            and(
              eq(purchaseOrderMessages.tenantId, tenantId),
              eq(purchaseOrderMessages.purchaseOrderId, purchaseOrderId),
            ),
          )
          .orderBy(asc(purchaseOrderMessages.createdAt), asc(purchaseOrderMessages.id)),
      "communication.purchase_order.list",
    )

  /** The e-mail this id already names, when it is the one requested now. */
  const replay = Effect.fnUntraced(function* (request: Requested) {
    const { tenantId, emailId } = request

    const [stored] = yield* database.query(
      (db) => db.select().from(purchaseOrderMessages).where(messageKey(tenantId, emailId)),
      "communication.purchase_order.find",
    )

    if (stored === undefined) return undefined

    return isSameRequest(stored, request)
      ? stored
      : yield* Effect.fail(new PurchaseOrderEmailIdInUse({ tenantId, emailId }))
  })

  /**
   * An earlier e-mail to this address may have arrived, so the request must name it. Asked again
   * after the insert, which waits for a worker that is just recording such an outcome.
   */
  const acknowledgeUnconfirmed = Effect.fnUntraced(function* (request: Requested, to: string) {
    const { tenantId, purchaseOrderId, emailId, resend } = request
    const earlier = (yield* ofOrder(tenantId, purchaseOrderId)).filter((row) => row.id !== emailId)
    const repeated = new Set(earlier.map((row) => row.resendOf))

    const unconfirmed = earlier.find(
      (row) => row.recipientAddress === to && row.status === "reconciling" && !repeated.has(row.id),
    )

    if (unconfirmed?.id === resend?.emailId) return

    return yield* unconfirmed === undefined
      ? Effect.fail(new CommunicationNotFound({ communicationId: resend!.emailId }))
      : Effect.fail(new PurchaseOrderEmailUnconfirmed({ purchaseOrderId, emailId: unconfirmed.id }))
  })

  const store = Effect.fnUntraced(function* (
    request: Requested,
    email: Effect.Success<ReturnType<typeof render>>,
  ) {
    const { tenantId, emailId, purchaseOrderId, contactId } = request
    yield* acknowledgeUnconfirmed(request, email.to)

    const [queued] = yield* database.query(
      (db) =>
        db
          .insert(purchaseOrderMessages)
          .values({
            id: emailId,
            tenantId,
            purchaseOrderId,
            contactId,
            recipientAddress: email.to,
            artifactId: uuidv7(),
            subject: email.subject,
            html: email.html,
            text: email.text,
            contentHash: email.contentHash,
            resendOf: request.resend?.emailId ?? null,
            resendReason: request.resend?.reason ?? null,
            requestedBy: request.principal.userAccountId,
            status: "queued",
          })
          .onConflictDoNothing()
          .returning(),
      "communication.purchase_order.queue",
    )

    if (queued !== undefined) {
      yield* acknowledgeUnconfirmed(request, email.to)
      yield* delivery.enqueue(tenantId, emailId)

      return queued
    }

    // Another request came first: this one repeated, or another e-mail to the same address.
    return (
      (yield* replay(request)) ??
      (yield* Effect.fail(new PurchaseOrderEmailInProgress({ purchaseOrderId, contactId })))
    )
  })

  /** Stores the reviewed e-mail and queues it. It cannot be taken back once a worker sends it. */
  const send = Effect.fn("PurchaseOrderEmailService.send")(function* (
    input: Schema.Codec.Encoded<typeof SendPurchaseOrderEmailInput>,
  ) {
    const request = yield* authorized(
      SendPurchaseOrderEmailInput,
      CommunicationCapabilities.communicationSend,
    )(input)

    const { purchaseOrderId, contactId } = request
    yield* mayReadEmails(request)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const repeated = yield* replay(request)

        if (repeated !== undefined) return yield* present(repeated)

        const email = yield* render(request)

        if (email.contentHash !== request.previewedContentHash) {
          return yield* Effect.fail(new PurchaseOrderEmailChanged({ purchaseOrderId, contactId }))
        }

        return yield* present(yield* store(request, email))
      }),
      "communication.purchase_order.send_transaction",
    )
  })

  /**
   * An e-mail shows an order and a supplier's address, so reading it needs both. Procurement decides
   * who may read the order, in the order's own legal entity.
   */
  const mayReadEmails = ({
    principal,
    tenantId,
    purchaseOrderId,
  }: typeof ListPurchaseOrderEmailsInput.Type) =>
    authorization
      .authorize({ principal, tenantId, capability: PartyCapabilities.partyRead })
      .pipe(Effect.andThen(procurement.getPurchaseOrder({ principal, tenantId, purchaseOrderId })))

  /** The e-mails of an order, oldest first, with every attempt. */
  const list = Effect.fn("PurchaseOrderEmailService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListPurchaseOrderEmailsInput>,
  ) {
    const decoded = yield* authorized(
      ListPurchaseOrderEmailsInput,
      CommunicationCapabilities.communicationRead,
    )(input)

    yield* mayReadEmails(decoded)

    return yield* Effect.forEach(yield* ofOrder(decoded.tenantId, decoded.purchaseOrderId), present)
  })

  return { preview, send, list, start: delivery.start, finish: delivery.finish }
})

export type PurchaseOrderEmailService = Effect.Success<typeof makePurchaseOrderEmailService>

export const PurchaseOrderEmailService = Context.Service<PurchaseOrderEmailService>(
  "tumaata/PurchaseOrderEmailService",
)

export const PurchaseOrderEmailLive = Layer.effect(
  PurchaseOrderEmailService,
  makePurchaseOrderEmailService,
)
