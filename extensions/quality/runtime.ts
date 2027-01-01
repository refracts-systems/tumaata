import * as Layer from "effect/Layer"

import { QualityCapabilities } from "./src/capabilities.ts"
import { InspectionReleaseSubject } from "./src/contract.ts"
import {
  QualityLive,
  QualityObjectsLive,
  QualityStockPortsLive,
  RecallSituationSourceLive,
  RecallsLive,
} from "./src/layers.ts"

/** What the composition root installs (ADR-0309). */
export const QualityRuntime = {
  services: Layer.merge(QualityLive, RecallsLive),
  contributions: Layer.mergeAll(
    QualityObjectsLive,
    QualityStockPortsLive,
    RecallSituationSourceLive,
  ),
  approvalSubjects: [InspectionReleaseSubject],
  ruleReaders: {
    "quality.category_inspection_rule": QualityCapabilities.inspectionRead,
    "quality.inspection_rule": QualityCapabilities.inspectionRead,
  },
  situationsWorker: [QualityCapabilities.recallRead],
}
