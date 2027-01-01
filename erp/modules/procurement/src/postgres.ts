import { and, asc, eq, inArray, sql } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Data from "effect/Data"

import {
  purchaseOrderLines,
  purchaseOrderLineTerms,
  purchaseOrders,
  purchaseReceiptLines,
  purchaseReceipts,
  supplierAccounts,
} from "../../../../db/schema/procurement.ts"
import {
  CurrentConsistencyToken,
  CurrentDatabaseTransaction,
  Database,
  FinancialMajorAmount,
  isDatabaseConstraint,
  PostgresReadYourWrites,
  ReplicaConsistencyFailure,
  uuidv7,
  type DrizzleTransaction,
} from "../../../../framework/foundation/mod.ts"
import { ApprovalService } from "../../../../framework/modules/approvals/mod.ts"
import type { Principal as PrincipalSchema } from "../../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  reachingCommand,
  reachingWarehouses,
} from "../../../../framework/modules/authorization/mod.ts"
import { ExchangeRateService } from "../../accounting/mod.ts"
import { InventoryService } from "../../inventory/mod.ts"
import { MessagingService } from "../../../../framework/modules/messaging/mod.ts"
import { NumberingService } from "../../../../framework/modules/numbering/mod.ts"
import { PartyService } from "../../party/mod.ts"
import { ProductService } from "../../product/mod.ts"
import { TaxService } from "../../tax/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"
import { PurchaseOrderLayout } from "./print-layout.ts"
import { PurchaseApprovalSubject } from "./documents-contract.ts"
import {
  CancelPurchaseOrderInput,
  ConfirmPurchaseOrderInput,
  CreatePurchaseOrderInput,
  CreateSupplierAccountInput,
  GetPurchaseOrderInput,
  GoodsReceipt,
  GoodsReceiptLine,
  ListPurchaseOrdersInput,
  ListPurchaseReceiptsInput,
  ListSupplierAccountsInput,
  ProcurementService,
  type PurchaseOrder,
  PurchaseOrderLineSnapshot,
  ReceivePurchaseOrderInput,
} from "./contract.ts"
import {
  PurchaseOrderConfirmationIdempotencyConflict,
  PurchaseOrderCurrencyRequired,
  PurchaseOrderHasReceipts,
  PurchaseOrderInvalidState,
  PurchaseOrderNotFound,
  PurchaseReceiptIdempotencyConflict,
  PurchaseReceiptInventoryReferenceNotFound,
  PurchaseReceiptLineDuplicate,
  PurchaseReceiptLineNotFound,
  PurchaseReceiptQuantityExceeded,
  PurchaseReceiptWarehouseLegalEntityMismatch,
  SupplierAccountAlreadyExists,
  SupplierAccountNotFound,
  SupplierRelationshipNotEligible,
  PurchaseOrderApprovalRequired,
} from "./errors.ts"
import {
  ProcurementPurchaseOrderConfirmedEvent,
  PurchaseOrderConfirmedEventPayload,
} from "./events.ts"
import {
  grantOf,
  canonicalReceiptLines,
  lineOrder,
  lineTermsJoin,
  loadSupplierRelationship,
  purchaseOrderLineListSelection,
  purchaseOrderLineSelection,
  purchaseOrderSelection,
  purchaseReceiptLineListSelection,
  purchaseReceiptLineSelection,
  purchaseReceiptSelection,
  sameReceiptLines,
  supplierAccountSelection,
  toGoodsReceipt,
  toGoodsReceiptLine,
  toPurchaseOrder,
  withProcurementOperationNames,
  checkBaseCurrency,
  receivingInto,
  requireOrderEntity,
} from "./store.ts"
import { makePurchaseOrderDocumentSnapshot } from "./document.ts"
import {
  defaultTaxCodes,
  estimateOrderTax,
  type LineTax,
  loadOrderableProducts,
  loadOrderProducts,
} from "./order-facts.ts"
import { ReceiptFollowUp } from "./receipt-follow-up.ts"
import { receiptHasOrder } from "./receipt-orders.ts"
import { closedUnits } from "./order-rest.ts"
import {
  ApprovalCover,
  CancellationDecision,
  ConfirmationDecision,
  decideApprovalCover,
  decideCancellation,
  decideConfirmation,
  deriveTotal,
} from "./order-lifecycle.ts"

type Principal = Schema.Schema.Type<typeof PrincipalSchema>

export type CancelPurchaseOrderOutcome = Data.TaggedEnum<{
  NotFound: {}
  Existing: {
    readonly order: PurchaseOrder
  }
  InvalidState: { readonly status: "draft" | "confirmed" | "cancelled" }
  HasReceipts: {}
  Cancelled: { readonly order: PurchaseOrder }
}>

export const CancelPurchaseOrderOutcome = Data.taggedEnum<CancelPurchaseOrderOutcome>()

export type ConfirmPurchaseOrderOutcome = Data.TaggedEnum<{
  NotFound: {}
  Existing: {
    readonly order: PurchaseOrder
  }
  IdempotencyConflict: {}
  InvalidState: { readonly status: "draft" | "confirmed" | "cancelled" }
  ApprovalRequired: { readonly status: "pending" | "approved" | "rejected" }
  Confirmed: {
    readonly order: PurchaseOrder
  }
}>

export const ConfirmPurchaseOrderOutcome = Data.taggedEnum<ConfirmPurchaseOrderOutcome>()

export const makeProcurementService = Effect.gen(function* () {
  const database = yield* Database
  const rates = yield* ExchangeRateService
  const readYourWrites = yield* Effect.serviceOption(PostgresReadYourWrites)
  const authorization = yield* AuthorizationService
  const reaching = reachingCommand(authorization)
  const party = yield* PartyService
  const products = yield* ProductService
  const tax = yield* TaxService
  const messaging = yield* MessagingService
  const numbering = yield* NumberingService
  const followReceipt = yield* ReceiptFollowUp
  const orderLayout = yield* PurchaseOrderLayout
  const approvalsOption = yield* Effect.serviceOption(ApprovalService)
  const clock = yield* Clock.Clock
  const now = () => new Date(clock.currentTimeMillisUnsafe())

  /**
   * Where an approval policy covers this total, every confirmation path needs it: the status of
   * the request still standing in the way, submitting one if none exists, or undefined when the
   * order may be confirmed.
   */
  const pendingApproval = (
    principal: Principal,
    tenantId: string,
    purchaseOrderId: string,
    legalEntityId: string | null,
    total: string,
  ) =>
    Effect.gen(function* () {
      if (Option.isNone(approvalsOption)) return undefined
      const approvals = approvalsOption.value
      const scope = { principal, tenantId }
      const subject = { subjectType: PurchaseApprovalSubject, subjectId: purchaseOrderId }
      // An order is in the base currency of its legal entity (PRC-CUR-1).
      const amount = { legalEntityId, amount: total, currency: null }

      if (
        !(yield* approvals.isRequired({
          ...scope,
          subjectType: subject.subjectType,
          ...amount,
        }))
      ) {
        return undefined
      }

      const granted = yield* approvals.getForSubject({ ...scope, ...subject })

      if (
        granted !== null &&
        ApprovalCover.$is("Covered")(decideApprovalCover(grantOf(granted), total))
      ) {
        // Its approver may have taken it back since it was read; the order is confirmed right after this.
        return (yield* approvals.useDecision({ ...scope, requestId: granted.id }))
          ? undefined
          : "pending"
      }

      // Leave a pending request so an approver can act on it.
      const request =
        granted ??
        (yield* approvals.submit({
          ...scope,
          ...subject,
          ...amount,
          reason: "Purchase order total exceeds the approval threshold",
        }))

      return request.status
    })

  /**
   * Gives the lines of a draft the position and unit they lack, as one written by a server from before
   * they were recorded does.
   */
  const completeDraftLines = Effect.fnUntraced(function* (
    tenantId: string,
    lines: ReadonlyArray<PurchaseOrderLineSnapshot>,
    ordered: Effect.Success<ReturnType<typeof loadOrderProducts>>,
  ) {
    if (lines.every((line) => line.position !== null && line.unitOfMeasure !== null)) return lines

    // The lines come in the order they are read, so a missing position continues it.
    const last = Math.max(0, ...lines.map((line) => line.position ?? 0))
    let added = 0

    const completed = lines.map((line) => ({
      ...line,
      position: line.position ?? last + ++added,
      unitOfMeasure: line.unitOfMeasure ?? ordered.get(line.itemId)!.unitOfMeasure,
    }))

    yield* Effect.forEach(
      completed,
      ({ id, position, unitOfMeasure }) =>
        database.query(
          (db) =>
            db
              .update(purchaseOrderLines)
              .set({ position, unitOfMeasure })
              .where(and(eq(purchaseOrderLines.tenantId, tenantId), eq(purchaseOrderLines.id, id))),
          "procurement.purchase_order.confirm.complete_line",
        ),
      { discard: true },
    )

    return completed
  })

  /**
   * Who issues the order and who it goes to. The parties stay locked until the order is confirmed. A
   * missing address is recorded as missing (ADR-0188 decision 10); foreign keys keep the rest present.
   */
  const orderParties = Effect.fnUntraced(
    function* (
      scope: { readonly principal: Principal; readonly tenantId: string },
      legalEntityId: string,
      relationshipId: string,
    ) {
      const relationship = yield* party.getRelationship({ ...scope, relationshipId })

      const { issuer, counterparty, documentLanguage, identity } = yield* party.lockDocumentParties(
        {
          ...scope,
          legalEntityId,
          counterpartyId: relationship.partyId,
          includeIdentity: true,
        },
      )

      return {
        documentLanguage,
        supplierId: counterparty.id,
        issuer: { name: issuer.name, ...identity!.issuer },
        supplier: { name: counterparty.name, ...identity!.counterparty },
      }
    },
    Effect.catchTags({
      LegalEntityNotFound: Effect.die,
      PartyNotFound: Effect.die,
      PartyRelationshipNotFound: Effect.die,
    }),
  )

  /** Records the estimated tax of every line while the order is still a draft. */
  const recordLineTax = (
    tenantId: string,
    purchaseOrderId: string,
    lines: ReadonlyArray<PurchaseOrderLineSnapshot>,
    byLine: ReadonlyMap<string, LineTax>,
  ) =>
    database.query(
      (db) =>
        db
          .insert(purchaseOrderLineTerms)
          .values(
            lines.map(({ id, taxCodeId }) => ({
              tenantId,
              purchaseOrderId,
              purchaseOrderLineId: id,
              taxCodeId,
              ...byLine.get(id)!,
            })),
          )
          .onConflictDoUpdate({
            target: [purchaseOrderLineTerms.tenantId, purchaseOrderLineTerms.purchaseOrderLineId],
            set: {
              netAmount: sql`excluded.net_amount`,
              taxRate: sql`excluded.tax_rate`,
              taxAmount: sql`excluded.tax_amount`,
            },
          }),
      "procurement.purchase_order.confirm.tax",
    )

  const service: ProcurementService = {
    createSupplierAccount: (input) =>
      Effect.gen(function* () {
        const { decoded, require } = yield* reaching(
          CreateSupplierAccountInput,
          ProcurementCapabilities.supplierAccountCreate,
        )(input)

        const relationship = yield* loadSupplierRelationship(party, decoded)
        yield* require(relationship.legalEntityId)

        const rows = yield* database
          .query(
            (db) =>
              db
                .insert(supplierAccounts)
                .values({
                  tenantId: decoded.tenantId,
                  supplierRelationshipId: decoded.supplierRelationshipId,
                  legalEntityId: relationship.legalEntityId,
                })
                .returning(supplierAccountSelection),
            "procurement.supplier_account.create",
          )
          .pipe(
            Effect.mapError((error) => {
              if (
                isDatabaseConstraint(error, "supplier_accounts_tenant_supplier_relationship_key")
              ) {
                return new SupplierAccountAlreadyExists({
                  tenantId: decoded.tenantId,
                  supplierRelationshipId: decoded.supplierRelationshipId,
                })
              }

              if (
                isDatabaseConstraint(
                  error,
                  "supplier_accounts_tenant_supplier_relationship_fkey",
                  "23503",
                )
              ) {
                return new SupplierRelationshipNotEligible({
                  tenantId: decoded.tenantId,
                  supplierRelationshipId: decoded.supplierRelationshipId,
                })
              }

              return error
            }),
          )

        const account = rows[0]!

        return {
          ...account,
          partyId: relationship.partyId,
          legalEntityId: relationship.legalEntityId,
        }
      }),
    // Fallow: memory and PostgreSQL adapters intentionally mirror public read authorization.
    // fallow-ignore-next-line code-duplication
    listSupplierAccounts: (input) =>
      Effect.gen(function* () {
        const { decoded, within } = yield* reaching(
          ListSupplierAccountsInput,
          ProcurementCapabilities.purchaseOrderRead,
        )(input)

        const named =
          decoded.search === undefined
            ? undefined
            : yield* party.searchRelationships({
                principal: decoded.principal,
                tenantId: decoded.tenantId,
                kind: "supplier",
                search: decoded.search.trim(),
              })

        const rows = yield* database.query(
          (db) =>
            db
              .select(supplierAccountSelection)
              .from(supplierAccounts)
              .where(
                and(
                  eq(supplierAccounts.tenantId, decoded.tenantId),
                  within(supplierAccounts.legalEntityId),
                  named === undefined
                    ? undefined
                    : inArray(supplierAccounts.supplierRelationshipId, [...named]),
                  decoded.relationshipId === undefined
                    ? undefined
                    : eq(supplierAccounts.supplierRelationshipId, decoded.relationshipId),
                ),
              )
              .orderBy(asc(supplierAccounts.id))
              .limit(decoded.limit ?? 200),
          "procurement.supplier_account.list",
        )

        return yield* Effect.forEach(rows, (row) =>
          loadSupplierRelationship(party, {
            principal: decoded.principal,
            tenantId: decoded.tenantId,
            supplierRelationshipId: row.supplierRelationshipId,
          }).pipe(
            Effect.map((relationship) => ({
              ...row,
              partyId: relationship.partyId,
              legalEntityId: relationship.legalEntityId,
            })),
          ),
        )
      }),
    // Fallow: memory and PostgreSQL adapters intentionally mirror public command authorization.
    // fallow-ignore-next-line code-duplication
    createPurchaseOrder: (input) =>
      Effect.gen(function* () {
        const { decoded, require } = yield* reaching(
          CreatePurchaseOrderInput,
          ProcurementCapabilities.purchaseOrderCreate,
        )(input)

        const total = deriveTotal(decoded.lines)
        yield* Schema.decodeUnknownEffect(FinancialMajorAmount)(total)

        const [account] = yield* database.query(
          (db) =>
            db
              .select({ supplierRelationshipId: supplierAccounts.supplierRelationshipId })
              .from(supplierAccounts)
              .where(
                and(
                  eq(supplierAccounts.tenantId, decoded.tenantId),
                  eq(supplierAccounts.id, decoded.supplierAccountId),
                ),
              ),
          "procurement.purchase_order.create.supplier",
        )

        if (account === undefined) {
          return yield* Effect.fail(
            new SupplierAccountNotFound({
              tenantId: decoded.tenantId,
              supplierAccountId: decoded.supplierAccountId,
            }),
          )
        }

        const { legalEntityId } = yield* party.getRelationship({
          principal: decoded.principal,
          tenantId: decoded.tenantId,
          relationshipId: account.supplierRelationshipId,
        })

        yield* require(legalEntityId)

        yield* checkBaseCurrency(rates, {
          principal: decoded.principal,
          tenantId: decoded.tenantId,
          legalEntityId,
          currency: decoded.currency,
        })

        const scope = { principal: decoded.principal, tenantId: decoded.tenantId }
        const itemIds = decoded.lines.map((line) => line.itemId)
        const ordered = yield* loadOrderableProducts(products, scope, itemIds)
        const taxCodes = yield* defaultTaxCodes(tax, scope, itemIds)

        const drafted = decoded.lines.map((line, index) => ({
          ...line,
          id: uuidv7(),
          position: index + 1,
          unitOfMeasure: ordered.get(line.itemId)!.unitOfMeasure,
          taxCodeId: taxCodes.get(line.itemId) ?? null,
        }))

        // Refuses a tax code that cannot be used while the order can still be drafted differently.
        yield* estimateOrderTax(tax, scope, now().toISOString().slice(0, 10), drafted)

        return yield* database
          .transaction(async (tx) => {
            const [order] = await tx
              .insert(purchaseOrders)
              .values({
                tenantId: decoded.tenantId,
                supplierAccountId: decoded.supplierAccountId,
                legalEntityId,
                currency: decoded.currency,
                total,
                createdBy: decoded.principal.userAccountId,
              })
              .returning(purchaseOrderSelection)

            const keys = { tenantId: decoded.tenantId, purchaseOrderId: order!.id }

            await tx
              .insert(purchaseOrderLines)
              .values(drafted.map(({ taxCodeId: _taxCodeId, ...line }) => ({ ...keys, ...line })))
            await tx.insert(purchaseOrderLineTerms).values(
              drafted.map(({ id, taxCodeId }) => ({
                ...keys,
                purchaseOrderLineId: id,
                taxCodeId,
              })),
            )

            const lines = await tx
              .select(purchaseOrderLineSelection)
              .from(purchaseOrderLines)
              .leftJoin(purchaseOrderLineTerms, lineTermsJoin)
              .where(
                and(
                  eq(purchaseOrderLines.tenantId, keys.tenantId),
                  eq(purchaseOrderLines.purchaseOrderId, keys.purchaseOrderId),
                ),
              )
              .orderBy(...lineOrder)

            return toPurchaseOrder(order!, lines)
          }, "procurement.purchase_order.create")
          .pipe(
            Effect.mapError((error) =>
              isDatabaseConstraint(error, "purchase_orders_tenant_supplier_account_fkey", "23503")
                ? new SupplierAccountNotFound({
                    tenantId: decoded.tenantId,
                    supplierAccountId: decoded.supplierAccountId,
                  })
                : error,
            ),
          )
      }),
    getPurchaseOrder: (input) =>
      Effect.gen(function* () {
        const { decoded, require } = yield* reaching(
          GetPurchaseOrderInput,
          ProcurementCapabilities.purchaseOrderRead,
        )(input)

        const consistencyToken = yield* CurrentConsistencyToken

        const readDatabase =
          consistencyToken === undefined
            ? database
            : Option.isSome(readYourWrites)
              ? yield* readYourWrites.value.wait(decoded.tenantId, consistencyToken)
              : yield* Effect.fail(new ReplicaConsistencyFailure({ reason: "disabled" }))

        const read = readDatabase.transaction(async (tx) => {
          const [row] = await tx
            .select({ ...purchaseOrderSelection, legalEntityId: purchaseOrders.legalEntityId })
            .from(purchaseOrders)
            .where(
              and(
                eq(purchaseOrders.tenantId, decoded.tenantId),
                eq(purchaseOrders.id, decoded.purchaseOrderId),
              ),
            )

          if (row === undefined) return undefined

          const lines = await tx
            .select(purchaseOrderLineSelection)
            .from(purchaseOrderLines)
            .leftJoin(purchaseOrderLineTerms, lineTermsJoin)
            .where(
              and(
                eq(purchaseOrderLines.tenantId, decoded.tenantId),
                eq(purchaseOrderLines.purchaseOrderId, row.id),
              ),
            )
            .orderBy(...lineOrder)

          return { order: toPurchaseOrder(row, lines), legalEntityId: row.legalEntityId }
        }, "procurement.purchase_order.get")

        const found =
          consistencyToken === undefined
            ? yield* read
            : yield* Effect.provideService(read, CurrentDatabaseTransaction, undefined)

        if (found === undefined) {
          return yield* Effect.fail(
            new PurchaseOrderNotFound({
              tenantId: decoded.tenantId,
              purchaseOrderId: decoded.purchaseOrderId,
            }),
          )
        }

        yield* require(found.legalEntityId)

        return found.order
      }),
    listPurchaseOrders: (input) =>
      Effect.gen(function* () {
        const { decoded, within } = yield* reaching(
          ListPurchaseOrdersInput,
          ProcurementCapabilities.purchaseOrderRead,
        )(input)

        return yield* database.transaction(async (tx) => {
          const orders = await tx
            .select(purchaseOrderSelection)
            .from(purchaseOrders)
            .where(
              and(
                eq(purchaseOrders.tenantId, decoded.tenantId),
                within(purchaseOrders.legalEntityId),
                decoded.supplierAccountId === undefined
                  ? undefined
                  : eq(purchaseOrders.supplierAccountId, decoded.supplierAccountId),
                decoded.status === undefined
                  ? undefined
                  : eq(purchaseOrders.status, decoded.status),
              ),
            )
            .orderBy(asc(purchaseOrders.id))
            .limit(decoded.limit ?? 200)

          if (orders.length === 0) return []

          const lines = await tx
            .select(purchaseOrderLineListSelection)
            .from(purchaseOrderLines)
            .leftJoin(purchaseOrderLineTerms, lineTermsJoin)
            .where(
              inArray(
                purchaseOrderLines.purchaseOrderId,
                orders.map((order) => order.id),
              ),
            )
            .orderBy(...lineOrder)

          const linesByOrder = new Map<string, PurchaseOrderLineSnapshot[]>()

          for (const { purchaseOrderId, ...line } of lines) {
            const orderLines = linesByOrder.get(purchaseOrderId) ?? []
            orderLines.push(line)
            linesByOrder.set(purchaseOrderId, orderLines)
          }

          return orders.map((order) => toPurchaseOrder(order, linesByOrder.get(order.id) ?? []))
        }, "procurement.purchase_order.list")
      }),
    // Fallow: memory and PostgreSQL adapters intentionally mirror public receipt-read authorization.
    // fallow-ignore-next-line code-duplication
    listPurchaseReceipts: (input) =>
      Effect.gen(function* () {
        const { decoded, ...read } = yield* reaching(
          ListPurchaseReceiptsInput,
          ProcurementCapabilities.purchaseOrderRead,
        )(input)

        yield* requireOrderEntity(database, read, decoded)

        return yield* database.transaction(async (tx) => {
          const receipts = await tx
            .select(purchaseReceiptSelection)
            .from(purchaseReceipts)
            .where(
              and(
                eq(purchaseReceipts.tenantId, decoded.tenantId),
                receiptHasOrder(tx, decoded.purchaseOrderId),
              ),
            )
            .orderBy(asc(purchaseReceipts.id))
            .limit(decoded.limit ?? 200)

          if (receipts.length === 0) return []

          const lines = await tx
            .select(purchaseReceiptLineListSelection)
            .from(purchaseReceiptLines)
            .where(
              and(
                eq(purchaseReceiptLines.tenantId, decoded.tenantId),
                eq(purchaseReceiptLines.purchaseOrderId, decoded.purchaseOrderId),
                inArray(
                  purchaseReceiptLines.receiptId,
                  receipts.map((receipt) => receipt.id),
                ),
              ),
            )

          const linesByReceipt = new Map<string, GoodsReceiptLine[]>()

          for (const line of lines) {
            const receiptLines = linesByReceipt.get(line.receiptId) ?? []
            receiptLines.push(toGoodsReceiptLine(line))
            linesByReceipt.set(line.receiptId, receiptLines)
          }

          return receipts.map((receipt) =>
            toGoodsReceipt(
              { ...receipt, purchaseOrderId: decoded.purchaseOrderId },
              linesByReceipt.get(receipt.id) ?? [],
            ),
          )
        }, "procurement.purchase_receipt.list")
      }),
    confirmPurchaseOrder: (input) =>
      Effect.gen(function* () {
        const { decoded, require } = yield* reaching(
          ConfirmPurchaseOrderInput,
          ProcurementCapabilities.purchaseOrderConfirm,
        )(input)

        const normalizedIdempotencyKey = decoded.idempotencyKey.trim()

        const result = yield* database
          .withTransaction(
            Effect.gen(function* () {
              const [row] = yield* database.query(
                (db) =>
                  db
                    .select({
                      ...purchaseOrderSelection,
                      confirmationIdempotencyKey: purchaseOrders.confirmationIdempotencyKey,
                      legalEntityId: purchaseOrders.legalEntityId,
                      supplierRelationshipId: supplierAccounts.supplierRelationshipId,
                    })
                    .from(purchaseOrders)
                    .innerJoin(
                      supplierAccounts,
                      and(
                        eq(supplierAccounts.tenantId, purchaseOrders.tenantId),
                        eq(supplierAccounts.id, purchaseOrders.supplierAccountId),
                      ),
                    )
                    .where(
                      and(
                        eq(purchaseOrders.tenantId, decoded.tenantId),
                        eq(purchaseOrders.id, decoded.purchaseOrderId),
                      ),
                    )
                    .for("update", { of: purchaseOrders }),
                "procurement.purchase_order.confirm.lookup",
              )

              if (row === undefined) return ConfirmPurchaseOrderOutcome.NotFound()

              yield* require(row.legalEntityId)

              const lines = yield* database.query(
                (db) =>
                  db
                    .select(purchaseOrderLineSelection)
                    .from(purchaseOrderLines)
                    .leftJoin(purchaseOrderLineTerms, lineTermsJoin)
                    .where(
                      and(
                        eq(purchaseOrderLines.tenantId, decoded.tenantId),
                        eq(purchaseOrderLines.purchaseOrderId, row.id),
                      ),
                    )
                    .orderBy(...lineOrder),
                "procurement.purchase_order.confirm.lines",
              )

              const current = toPurchaseOrder(row, lines)

              const decision = decideConfirmation(row, normalizedIdempotencyKey)

              if (ConfirmationDecision.$is("Existing")(decision)) {
                return ConfirmPurchaseOrderOutcome.Existing({ order: current })
              }

              if (ConfirmationDecision.$is("IdempotencyConflict")(decision)) {
                return ConfirmPurchaseOrderOutcome.IdempotencyConflict()
              }

              if (ConfirmationDecision.$is("InvalidState")(decision)) {
                return ConfirmPurchaseOrderOutcome.InvalidState({ status: decision.status })
              }

              const { currency, legalEntityId } = row

              if (currency === null || legalEntityId === null) {
                return yield* Effect.fail(
                  new PurchaseOrderCurrencyRequired({
                    tenantId: decoded.tenantId,
                    purchaseOrderId: row.id,
                  }),
                )
              }

              // Before the threshold, so a foreign amount is never compared with it (ADR-0188).
              yield* checkBaseCurrency(rates, {
                principal: decoded.principal,
                tenantId: decoded.tenantId,
                legalEntityId,
                currency,
              })

              const pending = yield* pendingApproval(
                decoded.principal,
                decoded.tenantId,
                row.id,
                legalEntityId,
                current.total,
              )

              if (pending !== undefined) {
                return ConfirmPurchaseOrderOutcome.ApprovalRequired({ status: pending })
              }

              const confirmedAt = now()
              const documentDate = confirmedAt.toISOString().slice(0, 10)
              const scope = { principal: decoded.principal, tenantId: decoded.tenantId }

              const ordered = yield* loadOrderProducts(
                products,
                scope,
                lines.map((line) => line.itemId),
              )

              const completed = yield* completeDraftLines(decoded.tenantId, lines, ordered)
              const estimate = yield* estimateOrderTax(tax, scope, documentDate, completed)
              yield* recordLineTax(decoded.tenantId, row.id, completed, estimate.byLine)

              const { supplierId, ...parties } = yield* orderParties(
                scope,
                legalEntityId,
                row.supplierRelationshipId,
              )

              // The number belongs to the legal entity recorded on the draft (ADR-0095, ADR-0188), the
              // same one the receipt takes; it is allocated in this transaction and returned on a retry.
              const allocated = yield* numbering
                .allocate({
                  tenantId: decoded.tenantId,
                  scopeId: legalEntityId,
                  documentType: "procurement.purchase_order",
                  documentId: row.id,
                  documentDate,
                  prefix: "PO/",
                })
                .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

              const order: PurchaseOrder = {
                ...current,
                status: "confirmed",
                number: allocated.number,
                confirmedAt: confirmedAt.toISOString(),
                taxTotal: estimate.taxTotal,
                grandTotal: estimate.grandTotal,
                lines: completed.map((line) => ({ ...line, ...estimate.byLine.get(line.id)! })),
              }

              // The checks above leave nothing the snapshot could refuse or fail to hash.
              const issuedSnapshot = yield* makePurchaseOrderDocumentSnapshot(order, {
                ...parties,
                legalEntityId,
                products: [...ordered.values()].map(({ id, code, name }) => ({ id, code, name })),
                capturedAt: confirmedAt.toISOString(),
              }).pipe(
                Effect.catchTags({
                  DocumentHashFailure: Effect.die,
                  PurchaseOrderInvalidState: Effect.die,
                }),
              )

              // The order keeps the layout it was confirmed with, so a reprint is the same.
              const printLayoutVersionId = yield* orderLayout
                .resolvedVersionId({
                  tenantId: decoded.tenantId,
                  legalEntityId,
                  partyId: supplierId,
                  customerGroupId: null,
                  language: parties.documentLanguage,
                })
                .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

              yield* database.query(
                (db) =>
                  db
                    .update(purchaseOrders)
                    .set({
                      status: "confirmed",
                      printLayoutVersionId,
                      confirmationIdempotencyKey: normalizedIdempotencyKey,
                      number: order.number,
                      taxTotal: order.taxTotal,
                      grandTotal: order.grandTotal,
                      issuedSnapshot,
                      confirmedAt,
                      updatedAt: confirmedAt,
                    })
                    .where(
                      and(
                        eq(purchaseOrders.tenantId, decoded.tenantId),
                        eq(purchaseOrders.id, decoded.purchaseOrderId),
                        eq(purchaseOrders.status, "draft"),
                      ),
                    ),
                "procurement.purchase_order.confirm.update",
              )

              const payload = yield* Schema.decodeUnknownEffect(PurchaseOrderConfirmedEventPayload)(
                {
                  purchaseOrderId: order.id,
                  supplierAccountId: order.supplierAccountId,
                  total: order.total,
                  currency,
                  taxTotal: estimate.taxTotal,
                },
              )

              yield* messaging.append({
                eventId: uuidv7(),
                eventType: ProcurementPurchaseOrderConfirmedEvent.id,
                eventVersion: ProcurementPurchaseOrderConfirmedEvent.version,
                tenantId: decoded.tenantId,
                aggregateType: ProcurementPurchaseOrderConfirmedEvent.aggregateType,
                aggregateId: order.id,
                commandId: `procurement.purchase_order.confirm:${normalizedIdempotencyKey}`,
                correlationId: `procurement.purchase_order:${order.id}`,
                causationId: null,
                idempotencyKey: normalizedIdempotencyKey,
                actorPrincipalId: decoded.principal.userAccountId,
                occurredAt: confirmedAt.toISOString(),
                payload,
                legalEntityId,
              })

              return ConfirmPurchaseOrderOutcome.Confirmed({ order })
            }),
            "procurement.purchase_order.confirm",
          )
          .pipe(
            Effect.mapError((error) =>
              isDatabaseConstraint(error, "purchase_orders_tenant_confirmation_idempotency_key")
                ? new PurchaseOrderConfirmationIdempotencyConflict({
                    tenantId: decoded.tenantId,
                    purchaseOrderId: decoded.purchaseOrderId,
                    idempotencyKey: normalizedIdempotencyKey,
                  })
                : error,
            ),
          )

        if (ConfirmPurchaseOrderOutcome.$is("NotFound")(result)) {
          return yield* Effect.fail(
            new PurchaseOrderNotFound({
              tenantId: decoded.tenantId,
              purchaseOrderId: decoded.purchaseOrderId,
            }),
          )
        }

        if (ConfirmPurchaseOrderOutcome.$is("IdempotencyConflict")(result)) {
          return yield* Effect.fail(
            new PurchaseOrderConfirmationIdempotencyConflict({
              tenantId: decoded.tenantId,
              purchaseOrderId: decoded.purchaseOrderId,
              idempotencyKey: normalizedIdempotencyKey,
            }),
          )
        }

        if (ConfirmPurchaseOrderOutcome.$is("InvalidState")(result)) {
          return yield* Effect.fail(
            new PurchaseOrderInvalidState({
              tenantId: decoded.tenantId,
              purchaseOrderId: decoded.purchaseOrderId,
              status: result.status,
            }),
          )
        }

        if (ConfirmPurchaseOrderOutcome.$is("ApprovalRequired")(result)) {
          return yield* Effect.fail(
            new PurchaseOrderApprovalRequired({
              tenantId: decoded.tenantId,
              purchaseOrderId: decoded.purchaseOrderId,
              status: result.status,
            }),
          )
        }

        return result.order
      }),
    cancelPurchaseOrder: (input) =>
      Effect.gen(function* () {
        const { decoded, require } = yield* reaching(
          CancelPurchaseOrderInput,
          ProcurementCapabilities.purchaseOrderCancel,
        )(input)

        const cancel = async (
          tx: DrizzleTransaction,
          row: Parameters<typeof toPurchaseOrder>[0],
        ) => {
          const lines = await tx
            .select(purchaseOrderLineSelection)
            .from(purchaseOrderLines)
            .leftJoin(purchaseOrderLineTerms, lineTermsJoin)
            .where(
              and(
                eq(purchaseOrderLines.tenantId, decoded.tenantId),
                eq(purchaseOrderLines.purchaseOrderId, row.id),
              ),
            )
            .orderBy(...lineOrder)

          const current = toPurchaseOrder(row, lines)

          const decision = decideCancellation(row.status)

          if (CancellationDecision.$is("AlreadyCancelled")(decision)) {
            return CancelPurchaseOrderOutcome.Existing({ order: current })
          }

          if (CancellationDecision.$is("InvalidState")(decision)) {
            return CancelPurchaseOrderOutcome.InvalidState({ status: decision.status })
          }

          const [receipt] = await tx
            .select({ id: purchaseReceiptLines.receiptId })
            .from(purchaseReceiptLines)
            .where(
              and(
                eq(purchaseReceiptLines.tenantId, decoded.tenantId),
                eq(purchaseReceiptLines.purchaseOrderId, decoded.purchaseOrderId),
              ),
            )
            .limit(1)

          if (receipt !== undefined) return CancelPurchaseOrderOutcome.HasReceipts()

          const [cancelled] = await tx
            .update(purchaseOrders)
            .set({ status: "cancelled", updatedAt: now() })
            .where(
              and(
                eq(purchaseOrders.tenantId, decoded.tenantId),
                eq(purchaseOrders.id, decoded.purchaseOrderId),
                eq(purchaseOrders.status, "confirmed"),
              ),
            )
            .returning(purchaseOrderSelection)

          return CancelPurchaseOrderOutcome.Cancelled({ order: toPurchaseOrder(cancelled!, lines) })
        }

        const result = yield* database.withTransaction(
          Effect.gen(function* () {
            const [row] = yield* database.query(
              (db) =>
                db
                  .select({
                    ...purchaseOrderSelection,
                    legalEntityId: purchaseOrders.legalEntityId,
                  })
                  .from(purchaseOrders)
                  .where(
                    and(
                      eq(purchaseOrders.tenantId, decoded.tenantId),
                      eq(purchaseOrders.id, decoded.purchaseOrderId),
                    ),
                  )
                  .for("update"),
              "procurement.purchase_order.cancel.lookup",
            )

            if (row === undefined) return CancelPurchaseOrderOutcome.NotFound()

            yield* require(row.legalEntityId)

            return yield* database.transaction(
              (tx) => cancel(tx, row),
              "procurement.purchase_order.cancel",
            )
          }),
          "procurement.purchase_order.cancel.atomic",
        )

        if (CancelPurchaseOrderOutcome.$is("NotFound")(result)) {
          return yield* Effect.fail(
            new PurchaseOrderNotFound({
              tenantId: decoded.tenantId,
              purchaseOrderId: decoded.purchaseOrderId,
            }),
          )
        }

        if (CancelPurchaseOrderOutcome.$is("InvalidState")(result)) {
          return yield* Effect.fail(
            new PurchaseOrderInvalidState({
              tenantId: decoded.tenantId,
              purchaseOrderId: decoded.purchaseOrderId,
              status: result.status,
            }),
          )
        }

        if (CancelPurchaseOrderOutcome.$is("HasReceipts")(result)) {
          return yield* Effect.fail(
            new PurchaseOrderHasReceipts({
              tenantId: decoded.tenantId,
              purchaseOrderId: decoded.purchaseOrderId,
            }),
          )
        }

        return result.order
      }),
    receivePurchaseOrder: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reachingWarehouses(authorization)(
          ReceivePurchaseOrderInput,
          ProcurementCapabilities.purchaseReceiptReceive,
        )(input)

        const normalizedIdempotencyKey = decoded.idempotencyKey.trim()
        const lines = canonicalReceiptLines(decoded.lines)

        const duplicateLine = lines.find(
          (line, index) =>
            index > 0 && lines[index - 1]!.purchaseOrderLineId === line.purchaseOrderLineId,
        )

        if (duplicateLine !== undefined) {
          return yield* Effect.fail(
            new PurchaseReceiptLineDuplicate({
              tenantId: decoded.tenantId,
              purchaseOrderId: decoded.purchaseOrderId,
              purchaseOrderLineId: duplicateLine.purchaseOrderLineId,
            }),
          )
        }

        const inventory = yield* InventoryService

        const loadExistingReceipt = () =>
          Effect.gen(function* () {
            const existingRows = yield* database.query(
              (db) =>
                db
                  .select(purchaseReceiptSelection)
                  .from(purchaseReceipts)
                  .where(
                    and(
                      eq(purchaseReceipts.tenantId, decoded.tenantId),
                      eq(purchaseReceipts.idempotencyKey, normalizedIdempotencyKey),
                    ),
                  )
                  .for("update"),
              "procurement.purchase_receipt.idempotency",
            )

            const existing = existingRows[0]

            if (existing === undefined) return undefined

            const existingLines = yield* database.query(
              (db) =>
                db
                  .select(purchaseReceiptLineSelection)
                  .from(purchaseReceiptLines)
                  .where(
                    and(
                      eq(purchaseReceiptLines.tenantId, decoded.tenantId),
                      eq(purchaseReceiptLines.receiptId, existing.id),
                    ),
                  ),
              "procurement.purchase_receipt.idempotency.lines",
            )

            // A receipt of several orders is not the one that this command would have recorded.
            const purchaseOrderId = existing.purchaseOrderId ?? existing.id

            return toGoodsReceipt(
              { ...existing, purchaseOrderId },
              existingLines.map(toGoodsReceiptLine),
            )
          })

        const acceptExistingReceipt = (receipt: GoodsReceipt) =>
          receipt.purchaseOrderId === decoded.purchaseOrderId &&
          receipt.warehouseId === decoded.warehouseId &&
          sameReceiptLines(lines, receipt.lines)
            ? Effect.succeed(receipt)
            : Effect.fail(
                new PurchaseReceiptIdempotencyConflict({
                  tenantId: decoded.tenantId,
                  purchaseOrderId: decoded.purchaseOrderId,
                  idempotencyKey: normalizedIdempotencyKey,
                }),
              )

        return yield* database
          .withTransaction(
            Effect.gen(function* () {
              yield* requireOrderEntity(
                database,
                receivingInto(reach, decoded.warehouseId),
                decoded,
              )

              const existing = yield* loadExistingReceipt()

              if (existing !== undefined) return yield* acceptExistingReceipt(existing)

              const orderRows = yield* database.query(
                (db) =>
                  db
                    .select(purchaseOrderSelection)
                    .from(purchaseOrders)
                    .where(
                      and(
                        eq(purchaseOrders.tenantId, decoded.tenantId),
                        eq(purchaseOrders.id, decoded.purchaseOrderId),
                      ),
                    )
                    .for("update"),
                "procurement.purchase_receipt.purchase_order",
              )

              const order = orderRows[0]

              if (order === undefined) {
                return yield* Effect.fail(
                  new PurchaseOrderNotFound({
                    tenantId: decoded.tenantId,
                    purchaseOrderId: decoded.purchaseOrderId,
                  }),
                )
              }

              if (order.status !== "confirmed") {
                return yield* Effect.fail(
                  new PurchaseOrderInvalidState({
                    tenantId: decoded.tenantId,
                    purchaseOrderId: decoded.purchaseOrderId,
                    status: order.status,
                  }),
                )
              }

              const concurrentExisting = yield* loadExistingReceipt()

              if (concurrentExisting !== undefined) {
                return yield* acceptExistingReceipt(concurrentExisting)
              }

              const [supplierAccount] = yield* database.query(
                (db) =>
                  db
                    .select({ supplierRelationshipId: supplierAccounts.supplierRelationshipId })
                    .from(supplierAccounts)
                    .where(
                      and(
                        eq(supplierAccounts.tenantId, decoded.tenantId),
                        eq(supplierAccounts.id, order.supplierAccountId),
                      ),
                    ),
                "procurement.purchase_receipt.supplier_account",
              )

              if (supplierAccount === undefined) {
                return yield* Effect.fail(
                  new SupplierAccountNotFound({
                    tenantId: decoded.tenantId,
                    supplierAccountId: order.supplierAccountId,
                  }),
                )
              }

              const supplierRelationship = yield* loadSupplierRelationship(party, {
                principal: decoded.principal,
                tenantId: decoded.tenantId,
                supplierRelationshipId: supplierAccount.supplierRelationshipId,
              })

              const legalEntityId = supplierRelationship.legalEntityId

              const orderLines = yield* database.query(
                (db) =>
                  db
                    .select({ ...purchaseOrderLineSelection, closed: closedUnits })
                    .from(purchaseOrderLines)
                    .leftJoin(purchaseOrderLineTerms, lineTermsJoin)
                    .where(
                      and(
                        eq(purchaseOrderLines.tenantId, decoded.tenantId),
                        eq(purchaseOrderLines.purchaseOrderId, decoded.purchaseOrderId),
                      ),
                    ),
                "procurement.purchase_receipt.purchase_order_lines",
              )

              const linesById = new Map(orderLines.map((line) => [line.id, line]))

              const receivedRows = yield* database.query(
                (db) =>
                  db
                    .select({
                      purchaseOrderLineId: purchaseReceiptLines.purchaseOrderLineId,
                      quantity: sql<string>`coalesce(sum(${purchaseReceiptLines.quantity}), 0)::text`,
                    })
                    .from(purchaseReceiptLines)
                    .where(
                      and(
                        eq(purchaseReceiptLines.tenantId, decoded.tenantId),
                        eq(purchaseReceiptLines.purchaseOrderId, decoded.purchaseOrderId),
                      ),
                    )
                    .groupBy(purchaseReceiptLines.purchaseOrderLineId),
                "procurement.purchase_receipt.received_quantities",
              )

              const receivedByLine = new Map(
                receivedRows.map((row) => [row.purchaseOrderLineId, row.quantity]),
              )

              for (const line of lines) {
                const orderLine = linesById.get(line.purchaseOrderLineId)

                if (orderLine === undefined) {
                  return yield* Effect.fail(
                    new PurchaseReceiptLineNotFound({
                      tenantId: decoded.tenantId,
                      purchaseOrderId: decoded.purchaseOrderId,
                      purchaseOrderLineId: line.purchaseOrderLineId,
                    }),
                  )
                }

                const received = receivedByLine.get(line.purchaseOrderLineId) ?? "0"

                const expected = BigInt(orderLine.quantity) - BigInt(orderLine.closed)

                if (BigInt(received) + BigInt(line.quantity) > expected) {
                  return yield* Effect.fail(
                    new PurchaseReceiptQuantityExceeded({
                      tenantId: decoded.tenantId,
                      purchaseOrderId: decoded.purchaseOrderId,
                      purchaseOrderLineId: line.purchaseOrderLineId,
                      ordered: orderLine.quantity,
                      received,
                      requested: line.quantity,
                    }),
                  )
                }
              }

              const [receipt] = yield* database.query(
                (db) =>
                  db
                    .insert(purchaseReceipts)
                    .values({
                      tenantId: decoded.tenantId,
                      purchaseOrderId: decoded.purchaseOrderId,
                      warehouseId: decoded.warehouseId,
                      legalEntityId,
                      idempotencyKey: normalizedIdempotencyKey,
                    })
                    .returning(purchaseReceiptSelection),
                "procurement.purchase_receipt.create",
              )

              const receivedLines: GoodsReceiptLine[] = []

              for (const line of lines) {
                const orderLine = linesById.get(line.purchaseOrderLineId)!

                const balance = yield* inventory
                  .receiveStock({
                    principal: decoded.principal,
                    tenantId: decoded.tenantId,
                    warehouseId: decoded.warehouseId,
                    itemId: orderLine.itemId,
                    quantity: line.quantity,
                    legalEntityId,
                    referenceId: receipt!.id,
                  })
                  .pipe(
                    Effect.catchTag("InventoryReferenceNotFound", () =>
                      Effect.fail(
                        new PurchaseReceiptInventoryReferenceNotFound({
                          tenantId: decoded.tenantId,
                          warehouseId: decoded.warehouseId,
                          itemId: orderLine.itemId,
                        }),
                      ),
                    ),
                    Effect.catchTag("InventoryWarehouseLegalEntityMismatch", () =>
                      Effect.fail(
                        new PurchaseReceiptWarehouseLegalEntityMismatch({
                          tenantId: decoded.tenantId,
                          warehouseId: decoded.warehouseId,
                          legalEntityId,
                        }),
                      ),
                    ),
                  )

                receivedLines.push({
                  id: uuidv7(),
                  purchaseOrderLineId: line.purchaseOrderLineId,
                  itemId: orderLine.itemId,
                  quantity: line.quantity,
                  unitOfMeasure: balance.unitOfMeasure,
                })
              }

              yield* database.query(
                (db) =>
                  db.insert(purchaseReceiptLines).values(
                    receivedLines.map((line) => ({
                      id: line.id,
                      tenantId: decoded.tenantId,
                      receiptId: receipt!.id,
                      purchaseOrderId: decoded.purchaseOrderId,
                      purchaseOrderLineId: line.purchaseOrderLineId,
                      itemId: line.itemId,
                      quantity: line.quantity,
                      unitOfMeasure: line.unitOfMeasure,
                    })),
                  ),
                "procurement.purchase_receipt.lines",
              )

              yield* followReceipt({
                principal: decoded.principal,
                tenantId: decoded.tenantId,
                purchaseOrderIds: [decoded.purchaseOrderId],
                receiptDate: receipt!.receivedAt.toISOString().slice(0, 10),
              })

              return toGoodsReceipt(
                { ...receipt!, purchaseOrderId: decoded.purchaseOrderId },
                receivedLines,
              )
            }),
            "procurement.purchase_receipt.receive",
          )
          .pipe(
            Effect.mapError((error) =>
              isDatabaseConstraint(error, "purchase_receipts_tenant_idempotency_key")
                ? new PurchaseReceiptIdempotencyConflict({
                    tenantId: decoded.tenantId,
                    purchaseOrderId: decoded.purchaseOrderId,
                    idempotencyKey: normalizedIdempotencyKey,
                  })
                : error,
            ),
          )
      }),
  }

  return withProcurementOperationNames(service)
})
