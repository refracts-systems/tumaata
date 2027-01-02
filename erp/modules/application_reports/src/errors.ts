import * as Schema from "effect/Schema"

import { Uuid } from "../../../../framework/foundation/mod.ts"

/** What the application reports about does not exist, or it may not read it. */
export class ReportAboutNotFound extends Schema.TaggedError<ReportAboutNotFound>()(
  "ReportAboutNotFound",
  { tenantId: Uuid, type: Schema.String, id: Uuid },
) {}

/** No report of this application has this kind and number. */
export class ReportNotFound extends Schema.TaggedError<ReportNotFound>()("ReportNotFound", {
  tenantId: Uuid,
  kind: Schema.String,
  number: Schema.String,
}) {}

export class ReportRefused extends Schema.TaggedError<ReportRefused>()("ReportRefused", {
  tenantId: Uuid,
  reason: Schema.Literals([
    /** The approved manifest has no such kind. */
    "ReportKindNotDeclared",
    /** The kind is not for things of this type. */
    "ReportAboutNotDeclared",
    /** The link leads elsewhere than `opensAt` of the manifest. */
    "ReportLinkElsewhere",
    /** Nothing can be true at an instant that has not come. */
    "ReportAsOfInFuture",
    /** The thing belongs to no legal entity, so nobody could be asked. */
    "ReportAboutWithoutLegalEntity",
    /** This number already reports about another thing. */
    "ReportAboutAnother",
    /** As many of its reports as an application may have ask for somebody at once. */
    "ReportsAskTooMuch",
  ]),
}) {}
