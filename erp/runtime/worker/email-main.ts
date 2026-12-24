import "../../../tooling/load-env.ts"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import postgres from "postgres"

import { SenderIdentity, Uuid } from "../../../framework/foundation/mod.ts"
import {
  layerSmtpEmailTransport,
  type SmtpRelayConfiguration,
} from "../../../framework/modules/integrations/mod.ts"
import { isMain } from "../../../tooling/entrypoint.ts"
import {
  readRuntimeConfiguration,
  type RuntimeEnvironment,
  type TumaataRuntimeConfiguration,
} from "../config.ts"
import { serviceLayers } from "../layers.ts"
import { runEscalationEmailsOnce } from "./escalation-emails.ts"
import { runPurchaseOrderEmailsOnce } from "./purchase-order-emails.ts"
import { runRemindersOnce } from "./reminders.ts"

const Text = Schema.String.check(Schema.isPattern(/\S/))

const EmailWorkerSettings = Schema.Struct({
  tenantId: Uuid,
  workerId: Text,
  userAccountId: Text,
  sender: SenderIdentity,
  host: Text,
  port: Schema.NumberFromString,
  security: Schema.Literals(["tls", "starttls"]),
  user: Text,
  password: Schema.RedactedFromValue(Text),
})

/** The switch is off, so the API takes no request to send and a worker would be a mistake. */
export class EmailSendingOff extends Schema.TaggedError<EmailSendingOff>()("EmailSendingOff", {}) {}

/** An empty line in an environment file is a setting that was not made. */
const setting = (environment: RuntimeEnvironment, name: string) => {
  const value = environment.get(name)?.trim()

  return value === "" ? undefined : value
}

/** Reads the settings of the e-mail worker, and says which one is missing or wrong. */
export const readEmailWorkerSettings = Effect.fnUntraced(function* (
  environment: RuntimeEnvironment,
) {
  const get = (name: string) => setting(environment, name)

  if (get("TUMAATA_EMAIL_SENDING") !== "true") return yield* Effect.fail(new EmailSendingOff())

  const displayName = get("TUMAATA_EMAIL_SENDER_NAME")
  const replyTo = get("TUMAATA_EMAIL_REPLY_TO")

  return yield* Schema.decodeUnknownEffect(EmailWorkerSettings)({
    tenantId: get("WORKER_TENANT_ID"),
    workerId: get("WORKER_ID"),
    userAccountId: get("TUMAATA_EMAIL_WORKER_USER_ID"),
    sender: Object.assign(
      { senderId: "tumaata", address: get("TUMAATA_EMAIL_SENDER_ADDRESS") },
      displayName === undefined ? null : { displayName },
      replyTo === undefined ? null : { replyTo },
    ),
    host: get("TUMAATA_SMTP_HOST"),
    port: get("TUMAATA_SMTP_PORT") ?? "465",
    security: get("TUMAATA_SMTP_SECURITY") ?? "tls",
    user: get("TUMAATA_SMTP_USER"),
    password: get("TUMAATA_SMTP_PASSWORD"),
  })
})

type EmailWorkerInput = Parameters<typeof runEscalationEmailsOnce>[0]

/** One pass over every kind of stored e-mail. */
export const runAllEmailsOnce = Effect.fn("Emails.runOnce")(function* (input: EmailWorkerInput) {
  yield* runEscalationEmailsOnce(input)
  yield* runPurchaseOrderEmailsOnce(input)
  yield* runRemindersOnce(input)
})

/**
 * Sends the stored e-mails of one tenant through the relay. Signing in and the first pass have to
 * succeed, so wrong settings or a missing right stop the start. After that a failed pass is reported
 * and the next still runs.
 */
export const startEmailWorker = (
  url: string,
  relay: SmtpRelayConfiguration,
  input: EmailWorkerInput,
  configuration: TumaataRuntimeConfiguration,
  intervalMs = 10_000,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = postgres(url)
      yield* Effect.addFinalizer(() => Effect.promise(() => client.end()))

      const pass = runAllEmailsOnce(input)

      yield* pass.pipe(
        Effect.andThen(Effect.logInfo("e-mail worker started")),
        Effect.andThen(
          Effect.forever(
            Effect.sleep(intervalMs).pipe(
              Effect.andThen(pass),
              Effect.catch((error) => Effect.logError("e-mail pass failed", error._tag)),
            ),
          ),
        ),
        Effect.provide(
          Layer.merge(serviceLayers(client, configuration), layerSmtpEmailTransport(relay)),
        ),
      )
    }),
  )

/**
 * Runs the e-mail worker of one tenant as its own process (ADR-0204,
 * `docs/operations/email-delivery.md`). Several may run at once.
 */
if (isMain(import.meta.url)) {
  const url = process.env["DATABASE_URL"]

  if (url === undefined || url.trim() === "") {
    console.error("DATABASE_URL is required")
    process.exit(1)
  }

  Effect.gen(function* () {
    const { tenantId, workerId, userAccountId, sender, ...relay } = yield* readEmailWorkerSettings({
      get: (name) => process.env[name],
    })

    yield* startEmailWorker(
      url,
      { ...relay, timeoutMs: 300_000 },
      { tenantId, workerId, sender, principal: { userAccountId, sessionId: "email-worker" } },
      yield* readRuntimeConfiguration(),
    )
  }).pipe(NodeRuntime.runMain)
}
