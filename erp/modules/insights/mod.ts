export {
  GroupKpis,
  GroupKpisInput,
  GroupStatements,
  GroupStatementsInput,
  InsightsService,
  IntercompanyLine,
  Kpi,
  KpiDetail,
  KpiDetailInput,
  KpiDocument,
  KpiName,
  Kpis,
  KpisInput,
  KpiStatus,
  KpiTarget,
  KpiTargets,
  ListKpiTargetsInput,
  Period,
  SetKpiTargetInput,
  UndeliveredKpi,
} from "./src/contract.ts"

export type {
  InsightsService as InsightsServiceContract,
  Kpis as KpisType,
} from "./src/contract.ts"

export { InsightsCapabilities } from "./src/capabilities.ts"

export { KpiTargetVersionConflict } from "./src/errors.ts"

export { InsightsLive, makeInsightsService } from "./src/layers.ts"

export { InsightsModule } from "./manifest.ts"
