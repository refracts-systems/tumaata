export { escalationCapability, SituationsCapabilities } from "./src/capabilities.ts"

export { SituationEscalatedEvent, SituationEventPayload } from "./src/events.ts"

export {
  AdvanceInput,
  AssignSituationsInput,
  Calendar,
  ConfigureCalendarInput,
  DetectInput,
  Detection,
  Escalations,
  Follow,
  FollowInput,
  GetCalendarInput,
  PublishServiceHoursInput,
  InboxItem,
  ListFollowsInput,
  ListInboxInput,
  ListSituationsInput,
  DetectionTime,
  DetectionTimesInput,
  detectorKey,
  FollowedFlow,
  MarkReadInput,
  NextStep,
  Severity,
  Situation,
  SituationsService,
  SituationType,
  SuggestNextStepsInput,
  UnfollowInput,
} from "./src/contract.ts"

export type {
  Follow as FollowType,
  InboxItem as InboxItemType,
  NextStep as NextStepType,
  Situation as SituationType_,
  SituationsService as SituationsServiceContract,
} from "./src/contract.ts"

export {
  CalendarInvalid,
  FollowNotAllowed,
  FollowNotFound,
  OwnerNotEligible,
  SituationAlreadyOwned,
  SituationNotFound,
  ServiceHoursChanged,
} from "./src/errors.ts"

export {
  type Finding,
  type Found,
  type SituationScope,
  type SituationSource,
  SituationSources,
  contributeSituations,
  NoSituationSourcesLive,
} from "./src/sources.ts"

export {
  brokenPromiseSeverity,
  lateOrderSeverity,
  allowanceSeverity,
  lotDateSeverity,
  quietRecallSeverity,
  deliveryDifferenceSeverity,
  LegalEntitySituationTypes,
  returnSeverity,
  TenantSituationTypes,
} from "./src/rules.ts"

export { SituationMemberWorkLive } from "./src/member-work.ts"

export { SituationsLive, makeSituationsService } from "./src/layers.ts"

export { SeverityWords, SituationTypeWords } from "./src/words.ts"

export { SituationsModule } from "./manifest.ts"

export {
  makeWorkingCalendar,
  WorkingCalendar,
  WorkingCalendarLive,
} from "./src/working-calendar.ts"

export { defaultWeekdays } from "./src/calendar-store.ts"

export {
  defaultHours,
  PublishedHours,
  serviceMillis,
  serviceUntil,
  ServiceHours,
  workingDaysAfter,
} from "./src/service-time.ts"
