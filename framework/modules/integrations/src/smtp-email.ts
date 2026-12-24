import { Readable } from "node:stream"

import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import MailComposer from "nodemailer/lib/mail-composer"
import SMTPConnection from "nodemailer/lib/smtp-connection"

import {
  CommunicationTransportFailure,
  communicationCorrelationHeader,
  EmailSubmission,
  EmailTransport,
  hasCommunicationCorrelationHeader,
  isSmtpAsciiMailbox,
  type PreparedEmail,
  smtpMessageIdForAttempt,
} from "../../../foundation/mod.ts"

const SmtpRelaySettings = Schema.Struct({
  host: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9.-]+$/)),
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  /** TLS from the first byte (port 465), or a mandatory upgrade before signing in (port 587). */
  security: Schema.Literals(["tls", "starttls"]),
  user: Schema.String.check(Schema.isPattern(/\S/)),
  /** For one message as a whole. RFC 1047 asks to wait minutes for the last answer. */
  timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 600_000 })),
})

export interface SmtpRelayConfiguration extends Schema.Schema.Type<typeof SmtpRelaySettings> {
  readonly password: Redacted.Redacted<string>
  /** A private certificate authority; omitted, the public ones are trusted. */
  readonly ca?: string
}

type FailureKind = CommunicationTransportFailure["kind"]

const failure = (kind: FailureKind, reason: string) =>
  new CommunicationTransportFailure({ providerId: "smtp", kind, reason, cause: null })

const connectionLimitMs = 30_000

/** The commands after which a lasting refusal is about this message, not about the settings. */
const aboutTheMessage = new Set(["RCPT TO", "DATA"])

/**
 * What an SMTP error proves (ADR-0204). Until the first byte of the message was read, nothing can
 * have arrived. After it, only the relay's own answer to the message proves that it was refused.
 * The relay's words stay out, because they can name the recipient.
 */
export const classifySmtpError = (error: SMTPConnection.SMTPError, bodyStarted: boolean) => {
  const code = error.responseCode
  const lasting = code !== undefined && code >= 500

  if (bodyStarted) {
    if (error.code !== "EMESSAGE" || code === undefined)
      return failure("unknown", "the relay did not answer for the message")

    return failure(lasting ? "permanent" : "temporary", `message refused (${code})`)
  }

  const step = error.command ?? "CONN"
  const detail = code ?? error.code ?? "no code"

  return failure(
    lasting && aboutTheMessage.has(step) ? "permanent" : "temporary",
    `nothing sent, failed at ${step} (${detail})`,
  )
}

const compose = (message: PreparedEmail, attemptId: string) => {
  const [to] = message.to

  return new MailComposer({
    from: { address: message.sender.address, name: message.sender.displayName ?? "" },
    to: [{ address: to!.address, name: to!.displayName ?? "" }],
    replyTo: message.sender.replyTo,
    messageId: smtpMessageIdForAttempt(attemptId, message.sender.address),
    subject: message.subject,
    html: message.html,
    text: message.text,
    headers: { [communicationCorrelationHeader]: message.communicationId },
    disableFileAccess: true,
    disableUrlAccess: true,
  })
    .compile()
    .build()
}

/** One recipient, no attachment: what every stored e-mail has today. */
const isSendable = (message: PreparedEmail) =>
  message.to.length === 1 &&
  message.cc.length === 0 &&
  message.bcc.length === 0 &&
  message.attachments.length === 0 &&
  hasCommunicationCorrelationHeader(message) &&
  [message.to[0]!.address, message.sender.address, message.sender.replyTo].every(
    (address) => address === undefined || isSmtpAsciiMailbox(address),
  )

/**
 * Sends stored e-mails through the SMTP relay of a deployment (ADR-0204). Each message has its own
 * connection, so what is known about one never depends on another.
 */
export const makeSmtpEmailTransport = Effect.fnUntraced(function* (
  configuration: SmtpRelayConfiguration,
) {
  const settings = yield* Schema.decodeUnknownEffect(SmtpRelaySettings)(configuration)

  /** Signs in and then, with a message, submits it. */
  const session = (
    mail: { readonly from: string; readonly to: string; readonly raw: Buffer } | null,
  ) =>
    Effect.callback<void, CommunicationTransportFailure>((resume) => {
      let bodyStarted = false

      const connection = new SMTPConnection({
        host: settings.host,
        port: settings.port,
        secure: settings.security === "tls",
        requireTLS: settings.security === "starttls",
        tls: { minVersion: "TLSv1.2", ca: configuration.ca },
        connectionTimeout: Math.min(settings.timeoutMs, connectionLimitMs),
        greetingTimeout: Math.min(settings.timeoutMs, connectionLimitMs),
        socketTimeout: settings.timeoutMs,
      })

      const finish = (outcome: Effect.Effect<void, CommunicationTransportFailure>) => {
        clearTimeout(deadline)
        resume(outcome)
      }

      const fail = (error: SMTPConnection.SMTPError) => {
        finish(Effect.fail(classifySmtpError(error, bodyStarted)))
        connection.close()
      }

      const succeed = () => {
        finish(Effect.void)
        connection.quit()
      }

      const deadline = setTimeout(() => fail(new Error("deadline")), settings.timeoutMs)

      const submit = (message: NonNullable<typeof mail>) => {
        // The connection reads this only after the relay said to go on, so reading marks the point
        // from which the message may arrive.
        const body = new Readable({
          read() {
            bodyStarted = true
            this.push(message.raw)
            this.push(null)
          },
        })

        connection.send({ from: message.from, to: [message.to] }, body, (error) =>
          error ? fail(error) : succeed(),
        )
      }

      connection.on("error", fail)
      connection.connect((connectError) => {
        if (connectError) return fail(connectError)

        connection.login(
          { user: settings.user, pass: Redacted.value(configuration.password) },
          (loginError) => {
            if (loginError) return fail(loginError)

            return mail === null ? succeed() : submit(mail)
          },
        )
      })

      return Effect.sync(() => {
        clearTimeout(deadline)
        connection.close()
      })
    })

  const send: EmailTransport["send"] = Effect.fn("SmtpEmail.send")(function* (input) {
    const { message, attemptId, smtpMessageId } =
      yield* Schema.decodeUnknownEffect(EmailSubmission)(input)

    const expectedId = smtpMessageIdForAttempt(attemptId, message.sender.address)

    if (!isSendable(message) || (smtpMessageId ?? expectedId) !== expectedId)
      return yield* Effect.fail(failure("permanent", "the message is not one this relay takes"))

    const raw = yield* Effect.tryPromise({
      try: () => compose(message, attemptId),
      catch: () => failure("permanent", "the message could not be composed"),
    })

    yield* session({ from: message.sender.address, to: message.to[0]!.address, raw })

    return {
      communicationId: message.communicationId,
      attemptId,
      providerId: "smtp",
      status: "accepted" as const,
      providerMessageId: null,
      observedAt: new Date().toISOString(),
    }
  })

  /** Signs in and out, so wrong settings are found before the first message. */
  const verify = session(null)

  return { send, verify }
})

/** The relay of a deployment. It is ready only after signing in once. */
export const layerSmtpEmailTransport = (configuration: SmtpRelayConfiguration) =>
  Layer.effect(
    EmailTransport,
    Effect.gen(function* () {
      const { send, verify } = yield* makeSmtpEmailTransport(configuration)
      yield* verify

      return { send }
    }),
  )
