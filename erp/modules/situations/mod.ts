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
} from "./src/errors.ts"

export { SituationsLive, makeSituationsService } from "./src/layers.ts"

export { SituationsModule } from "./manifest.ts"

export {
  DueAfterInput,
  makeWorkingCalendar,
  WorkingCalendar,
  WorkingCalendarLive,
} from "./src/working-calendar.ts"
