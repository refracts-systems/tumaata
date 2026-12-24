export { HelpdeskCapabilities } from "./src/capabilities.ts"

export {
  AssignTicketInput,
  CreateIncidentInput,
  CreateTicketInput,
  GetIncidentInput,
  HelpdeskService,
  Incident,
  LinkTicketInput,
  ListTicketsInput,
  MoveTicketTierInput,
  ResolveIncidentInput,
  ResolveTicketInput,
  slaWorkingDays,
  Ticket,
  TicketEvent,
  TicketEventKind,
  TicketLevel,
  TicketPriority,
  ticketPriorityOf,
  TicketQueryInput,
  TicketStatus,
  TicketTier,
  TransitionTicketInput,
} from "./src/contract.ts"

export {
  IncidentInvalidState,
  IncidentNotFound,
  TicketAlreadyInIncident,
  TicketAssigneeRefused,
  TicketInvalidState,
  TicketNotFound,
  TicketSubjectRefused,
  TicketTierInvalid,
} from "./src/errors.ts"

export { HelpdeskLive, makeHelpdeskService } from "./src/layers.ts"

export { HelpdeskModule } from "./manifest.ts"
