import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { NumberingLive } from "../../../../framework/modules/numbering/mod.ts"
import { SalesService } from "./contract.ts"
import { NoCreditExposureLive } from "./credit.ts"
import { makeSalesMemoryStore } from "./memory.ts"
import { NoOrderApprovalCheckLive } from "./order-approval.ts"
import { makeSalesPostgresStore } from "./postgres.ts"
import { makeSalesServiceFromStore } from "./service.ts"
import { OrderReceivableTerms } from "./receivable-terms.ts"

const makeServiceWithCredit = makeSalesServiceFromStore(makeSalesPostgresStore)

/**
 * Without approvals and a source of what customers owe, so no credit limit is ever reached, and with PostgreSQL
 * numbering on the calendar year; the runtime's `SalesLive` takes its own numbering instead.
 */
export const makeSalesService = makeServiceWithCredit.pipe(
  Effect.provide(NoCreditExposureLive),
  Effect.provide(NoOrderApprovalCheckLive),
  Effect.provide(NumberingLive),
  Effect.provideService(OrderReceivableTerms, {
    read: () => Effect.succeed({ termId: null, name: null, netDays: 0 }),
  }),
)

/** Needs a `CreditExposure`, an `OrderApprovalCheck`, and a `NumberingService`, which the runtime provides. */
export const SalesLive = Layer.effect(SalesService, makeServiceWithCredit)

export const makeSalesTestLayer = () =>
  Layer.effect(
    SalesService,
    makeSalesServiceFromStore(Effect.succeed(makeSalesMemoryStore())),
  ).pipe(Layer.provide(Layer.merge(NoCreditExposureLive, NoOrderApprovalCheckLive)))
