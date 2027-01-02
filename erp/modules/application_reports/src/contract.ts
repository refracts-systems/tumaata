import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { InstantString, TrimmedText, Uuid } from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { DocumentsServiceContract } from "../../documents/mod.ts"
import type { ReportAboutNotFound, ReportNotFound, ReportRefused } from "./errors.ts"

/** How soon somebody has to look, in the words of a situation (ADR-0129). */
export const Attention = Schema.Literals(["low", "medium", "high"])

export type Attention = Schema.Schema.Type<typeof Attention>

/** The names by which an application finds its own report again. */
const key = {
  /** One of the kinds of its manifest. */
  kind: Schema.String.check(Schema.isMaxLength(63)),
  /** The application's own number, such as that of a receipt. */
  number: TrimmedText(100),
}

const Scoped = { principal: Principal, tenantId: Uuid }

/** The whole report as it is now, so the same one sent twice changes nothing. */
export const RecordReportPayload = Schema.Struct({
  ...key,
  /** What it is about; this never changes. */
  about: Schema.Struct({ type: Schema.String.check(Schema.isMaxLength(120)), id: Uuid }),
  /** When this was true at the application. One that is older than what is stored changes nothing. */
  asOf: InstantString,
  /** The state in a few words of the application, such as "Diserahkan ke kurir". */
  state: TrimmedText(60),
  title: Schema.optionalKey(Schema.NullOr(TrimmedText(200))),
  /** Where it opens, on the server that the manifest names in `opensAt`. */
  link: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(2_000)))),
  /** Left out, or null, when nobody has to do anything; that also ends what it asked before. */
  attention: Schema.optionalKey(Schema.NullOr(Attention)),
})

export const RecordReportInput = Schema.Struct({ ...Scoped, ...RecordReportPayload.fields })

export const WithdrawReportPayload = Schema.Struct({ ...key, asOf: InstantString })

export const WithdrawReportInput = Schema.Struct({ ...Scoped, ...WithdrawReportPayload.fields })

export const Report = Schema.Struct({
  id: Uuid,
  kind: Schema.String,
  number: Schema.String,
  about: Schema.Struct({ type: Schema.String, id: Uuid }),
  legalEntityId: Uuid,
  asOf: InstantString,
  state: Schema.String,
  title: Schema.NullOr(Schema.String),
  link: Schema.NullOr(Schema.String),
  attention: Schema.NullOr(Attention),
  withdrawn: Schema.Boolean,
})

export type Report = Schema.Schema.Type<typeof Report>

/** Reading what a report is about fails as any reference does. */
type CommonFailure = Effect.Error<ReturnType<DocumentsServiceContract["references"]>>

export interface ApplicationReportService {
  /**
   * Keeps what the calling application says about a thing in tumaata, and answers with what is stored: a
   * newer report stays when an older one arrives after it (ADR-0315).
   */
  readonly record: (
    input: Schema.Codec.Encoded<typeof RecordReportInput>,
  ) => Effect.Effect<Report, ReportAboutNotFound | ReportRefused | CommonFailure>
  /** Nobody sees it any more, until the application reports it again at a later instant. */
  readonly withdraw: (
    input: Schema.Codec.Encoded<typeof WithdrawReportInput>,
  ) => Effect.Effect<Report, ReportNotFound | ReportRefused | CommonFailure>
}

export const ApplicationReportService = Context.Service<ApplicationReportService>(
  "tumaata/ApplicationReportService",
)
