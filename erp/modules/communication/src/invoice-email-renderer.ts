import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  CommunicationRenderFailure,
  EmailRenderer,
  EmailRenderInput,
  sha256Hex,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { escapeHtml } from "./html.ts"
import { invoiceTemplate } from "./invoice-template.ts"

const InvoiceEmailData = Schema.Struct({ invoiceNumber: Schema.String, issuerName: Schema.String })

const unsupported = () =>
  new CommunicationRenderFailure({ reason: "unsupported invoice email input", cause: null })

type Input = Schema.Schema.Type<typeof EmailRenderInput>

const matchesIntent = (input: Input) =>
  input.intent.intentType === "invoice-issued" &&
  input.intent.subject.owner === "billing" &&
  input.intent.subject.type === "customer_invoice" &&
  input.intent.audience.type === "billing-contact" &&
  input.intent.audience.subject.owner === input.intent.subject.owner &&
  input.intent.audience.subject.type === input.intent.subject.type &&
  input.intent.audience.subject.id === input.intent.subject.id &&
  input.intent.channels.length === 1 &&
  input.intent.channels[0] === "email"

const matchesContext = (input: Input) =>
  input.intent.locale === invoiceTemplate.locale &&
  input.intent.timezone === input.context.timezone &&
  input.intent.tenantId === input.context.tenantId &&
  input.intent.communicationId === input.context.communicationId &&
  input.context.contextType === invoiceTemplate.contextType &&
  input.context.contextVersion === invoiceTemplate.contextVersion &&
  input.context.locale === invoiceTemplate.locale

const matchesTemplate = (input: Input) =>
  input.template.templateId === invoiceTemplate.templateId &&
  input.template.templateVersion === invoiceTemplate.templateVersion &&
  input.template.contextType === invoiceTemplate.contextType &&
  input.template.contextVersion === invoiceTemplate.contextVersion &&
  input.template.locale === invoiceTemplate.locale

const matchesNodes = (input: Input, subject: string, body: string) => {
  const [heading, paragraph] = input.message.nodes

  return (
    input.message.nodes.length === 2 &&
    heading?._tag === "heading" &&
    heading.level === 1 &&
    heading.text === subject &&
    paragraph?._tag === "text" &&
    paragraph.text === body
  )
}

const matchesMessage = (input: Input, subject: string, body: string) =>
  input.message.subject === subject &&
  input.message.preheader === undefined &&
  matchesNodes(input, subject, body)

const matchesAttachment = (input: Input) => {
  const attachment = input.message.attachments[0]

  return (
    input.message.attachments.length === 1 &&
    attachment?.filename === "invoice.pdf" &&
    attachment.mediaType === "application/pdf" &&
    attachment.disposition === "attachment" &&
    attachment.contentId === undefined
  )
}

/** Invoice-only candidate; it is not composed into the production runtime. */
export const makeInvoiceEmailEvaluationRenderer = (): EmailRenderer => ({
  render: Effect.fn("InvoiceEmailEvaluationRenderer.render")(function* (input) {
    const decoded = yield* Schema.decodeUnknownEffect(EmailRenderInput)(input)
    const data = yield* Schema.decodeUnknownEffect(InvoiceEmailData)(decoded.context.data)
    const subject = `Invoice ${data.invoiceNumber}`
    const body = `Please find your invoice from ${data.issuerName} attached.`

    if (
      !matchesIntent(decoded) ||
      !matchesContext(decoded) ||
      !matchesTemplate(decoded) ||
      !matchesMessage(decoded, subject, body) ||
      !matchesAttachment(decoded)
    )
      return yield* Effect.fail(unsupported())

    const html = `<h1>${escapeHtml(subject)}</h1><p>${escapeHtml(body)}</p>`
    const text = `${subject}\n\n${body}`
    const hash = (value: string) => sha256Hex(value).pipe(Effect.mapError(() => unsupported()))

    return {
      artifactId: uuidv7(),
      communicationId: decoded.intent.communicationId,
      tenantId: decoded.intent.tenantId,
      channel: "email" as const,
      template: decoded.template,
      subject,
      html,
      text,
      htmlHash: yield* hash(html),
      textHash: yield* hash(text),
      attachments: decoded.message.attachments,
      rendererVersion: "tumaata-invoice-email@1",
      createdAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    }
  }),
})

export const InvoiceEmailEvaluationRendererLive = Layer.succeed(
  EmailRenderer,
  makeInvoiceEmailEvaluationRenderer(),
)
