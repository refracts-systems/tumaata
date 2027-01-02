import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { ApplicationReportRules, Capability } from "../../framework/modules/authorization/mod.ts"
import { ApplicationReportsCapabilities } from "../modules/application_reports/mod.ts"
import { DocumentNodeType } from "../modules/documents/mod.ts"
import { BusinessFlows } from "../modules/situations/mod.ts"
import { objectTypes } from "./objects.ts"

/**
 * What applications may report about: the documents of a chain, where a report is shown beside them
 * (ADR-0315). Who has access is never answered by an application.
 */
export const applicationReportRules = {
  record: ApplicationReportsCapabilities.reportRecord,
  about: new Map(
    DocumentNodeType.literals.map((type) => [
      type,
      Schema.decodeUnknownSync(Capability)(
        objectTypes.find((object) => object.type === type)?.read,
      ),
    ]),
  ),
  flows: BusinessFlows.filter((flow) => flow !== "access"),
}

export const ApplicationReportRulesLive = Layer.succeed(
  ApplicationReportRules,
  applicationReportRules,
)
