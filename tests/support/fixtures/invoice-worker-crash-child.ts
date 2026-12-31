import * as Effect from "effect/Effect"
import * as Cause from "effect/Cause"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Predicate from "effect/Predicate"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import postgres from "postgres"

import {
  Database,
  DurableJobEnqueuer,
  EmailRenderer,
  EmailTransport,
} from "../../../framework/foundation/mod.ts"
import { makePostgresDatabase } from "../../../framework/platform/mod.ts"
import {
  AuthorizationService,
  makeAuthorizationService,
} from "../../../framework/modules/authorization/mod.ts"
import { MessagingService } from "../../../framework/modules/messaging/mod.ts"
import {
  makeSmtpInvoiceEvaluationTransport,
  SmtpInvoiceEvaluationConfiguration,
} from "../../../framework/modules/integrations/mod.ts"
import { AccountingService } from "../../../erp/modules/accounting/mod.ts"
import { InventoryService } from "../../../erp/modules/inventory/mod.ts"
import { SalesService } from "../../../erp/modules/sales/mod.ts"
import {
  InvoiceRenderEvaluationService,
  makeInvoiceRenderEvaluationService,
} from "../../../erp/modules/billing/mod.ts"
import {
  PartyContactService,
  PartyContactsLive,
  PartyService,
  makePartyService,
} from "../../../erp/modules/party/mod.ts"
import {
  ProcessService,
  makeProcessJobEnqueuer,
  makeProcessService,
  InvoicePreflightResumeEvidence,
} from "../../../erp/modules/process/mod.ts"
import {
  CommunicationAttemptLog,
  CommunicationAttemptLogLive,
  CommunicationConfiguration,
  InvoiceCommunicationEvaluationService,
  InvoiceDeliveryExecutionService,
  makeInvoiceCommunicationEvaluationService,
  makeInvoiceDeliveryExecutionService,
  makeInvoicePreflightResumeEvidence,
} from "../../../erp/modules/communication/mod.ts"
import { runInvoiceCommunicationEvaluationOnce } from "../../../erp/runtime/worker/invoice-communication-evaluation.ts"
import { partial } from "../partial.ts"
import { standardInvoiceForms } from "../standard-invoice-form.ts"

type Input = {
  databaseUrl: string
  tenantId: string
  principal: { userAccountId: string; sessionId: string }
  partyId: string
  contactId: string
  port: number
  certificate: string
  mode: "crash" | "recover"
}

process.once("message", (input: Input) => {
  const program = Effect.scoped(
    Effect.gen(function* () {
      const client = yield* Effect.acquireRelease(
        Effect.sync(() => postgres(input.databaseUrl, { max: 4 })),
        (connection) => Effect.promise(() => connection.end()),
      )

      const database = makePostgresDatabase(client)

      const authorization = yield* makeAuthorizationService.pipe(
        Effect.provideService(Database, database),
      )

      const base = Layer.mergeAll(
        Layer.succeed(Database, database),
        Layer.succeed(AuthorizationService, authorization),
      )

      const party = yield* makePartyService.pipe(Effect.provide(base))

      const contacts = yield* PartyContactService.pipe(
        Effect.provide(PartyContactsLive.pipe(Layer.provide(base))),
      )

      const billing = yield* makeInvoiceRenderEvaluationService.pipe(
        Effect.provide(
          Layer.mergeAll(standardInvoiceForms, base, Layer.succeed(PartyService, party)),
        ),
      )

      const processService = yield* makeProcessService.pipe(
        Effect.provide(
          Layer.mergeAll(
            base,
            Layer.succeed(MessagingService, partial<MessagingService>()({})),
            Layer.succeed(AccountingService, partial<AccountingService>()({})),
            Layer.succeed(InventoryService, partial<InventoryService>()({})),
            Layer.succeed(SalesService, partial<SalesService>()({})),
          ),
        ),
      )

      const jobs = yield* makeProcessJobEnqueuer.pipe(Effect.provideService(Database, database))

      const attemptLog = yield* CommunicationAttemptLog.pipe(
        Effect.provide(
          CommunicationAttemptLogLive.pipe(Layer.provide(Layer.succeed(Database, database))),
        ),
      )

      const communication = yield* makeInvoiceCommunicationEvaluationService.pipe(
        Effect.provide(
          Layer.mergeAll(
            base,
            Layer.succeed(DurableJobEnqueuer, jobs),
            Layer.succeed(InvoiceRenderEvaluationService, billing),
            Layer.succeed(PartyContactService, contacts),
            Layer.succeed(EmailRenderer, partial<EmailRenderer>()({})),
            Layer.succeed(CommunicationAttemptLog, attemptLog),
            Layer.succeed(CommunicationConfiguration, {
              sender: { senderId: "billing", address: "issuer@example.test" },
            }),
          ),
        ),
      )

      const evidence = yield* makeInvoicePreflightResumeEvidence.pipe(Effect.provide(base))

      const execution = yield* makeInvoiceDeliveryExecutionService.pipe(
        Effect.provide(
          Layer.mergeAll(
            base,
            Layer.succeed(ProcessService, processService),
            Layer.succeed(CommunicationAttemptLog, attemptLog),
            Layer.succeed(InvoiceCommunicationEvaluationService, communication),
            Layer.succeed(InvoicePreflightResumeEvidence, evidence),
          ),
        ),
      )

      const actual = yield* makeSmtpInvoiceEvaluationTransport.pipe(
        Effect.provideService(SmtpInvoiceEvaluationConfiguration, {
          host: "127.0.0.1",
          port: input.port,
          user: "test",
          password: Redacted.make("test-only"),
          timeoutMs: 5000,
          ca: input.certificate,
        }),
      )

      const transport: EmailTransport = {
        send: (submission) =>
          actual.send(submission).pipe(
            Effect.flatMap((receipt) => {
              if (input.mode === "recover") return Effect.succeed(receipt)

              return Effect.callback<never>(() => {
                process.send?.({ status: "accepted" })
              })
            }),
          ),
      }

      const result = yield* runInvoiceCommunicationEvaluationOnce({
        principal: input.principal,
        tenantId: input.tenantId,
        workerId: `child-${input.mode}`,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(AuthorizationService, authorization),
            Layer.succeed(ProcessService, processService),
            Layer.succeed(InvoiceCommunicationEvaluationService, communication),
            Layer.succeed(InvoiceDeliveryExecutionService, execution),
            Layer.succeed(InvoiceRenderEvaluationService, billing),
            Layer.succeed(EmailTransport, transport),
          ),
        ),
      )

      const contactBook = yield* contacts.getContactBook({
        principal: input.principal,
        tenantId: input.tenantId,
        partyId: input.partyId,
      })

      if (!contactBook.contacts.some((contact) => contact.id === input.contactId))
        return { status: "contact-missing" }

      return result
    }),
  )

  Effect.runCallback(program, {
    onExit: (exit) => {
      if (process.send === undefined) return

      if (Exit.isFailure(exit)) {
        const failure = Cause.findError(exit.cause)

        const status =
          Result.isSuccess(failure) && Predicate.isTagged(failure.success, "AuthorizationDenied")
            ? "authorization-denied"
            : "failed"

        process.send({ status }, () => process.exit(1))

        return
      }

      process.send({ status: exit.value.status }, () => process.disconnect())
    },
  })
})
