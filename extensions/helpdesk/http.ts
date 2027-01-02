// HTTP adapter for this extension (ADR-0094, ADR-0132). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"

import { CalendarDate } from "../../framework/foundation/mod.ts"
import {
  ApiErrors,
  BaseApiErrorPolicy,
  BearerAuth,
  CurrentPrincipal,
  ForPeople,
  TenantHeaders,
  Uuid,
  apiErrorMapping,
  moduleApi,
} from "../../framework/modules/http/mod.ts"
import { RuleChangeNote } from "../../framework/modules/authorization/mod.ts"
import {
  AgreementUse,
  Handover,
  HandoverStatus,
  HandoverTicket,
  HelpdeskService,
  Incident,
  OpenCustomerReturnPayload,
  RecordTimePayload,
  ServiceAgreement,
  ServiceReportLine,
  ServiceTarget,
  SignAgreementPayload,
  Ticket,
  TicketClock,
  TicketEvent,
  TicketLevel,
  TicketMessage,
  TicketPriority,
  TicketReturn,
  TicketTier,
  TimeEntry,
  WithdrawTimeInput,
} from "./mod.ts"

const limit = Schema.NumberFromString.pipe(
  Schema.check(Schema.isInt()),
  Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
)

export const HelpdeskHttpGroup = HttpApiGroup.make("Helpdesk")
  .add(
    HttpApiEndpoint.post("createTicket", "/helpdesk/tickets", {
      headers: TenantHeaders,
      payload: Schema.Struct({
        legalEntityId: Uuid,
        title: Schema.String,
        description: Schema.optionalKey(Schema.String),
        category: Schema.optionalKey(Schema.String),
        priority: Schema.optionalKey(TicketPriority),
        impact: Schema.optionalKey(TicketLevel),
        urgency: Schema.optionalKey(TicketLevel),
        customerId: Schema.optionalKey(Uuid),
        subjectType: Schema.optionalKey(Schema.String),
        subjectId: Schema.optionalKey(Uuid),
        sourceReference: Schema.optionalKey(Schema.String),
      }),
      success: Ticket,
      error: ApiErrors,
    })
      .middleware(BearerAuth)
      .annotate(ForPeople, true),
  )
  .add(
    HttpApiEndpoint.get("listMyTickets", "/helpdesk/tickets/mine", {
      headers: TenantHeaders,
      query: { legalEntityId: Schema.optionalKey(Uuid), limit: Schema.optionalKey(limit) },
      success: Schema.Array(Ticket),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("helpdeskQueue", "/helpdesk/tickets", {
      headers: TenantHeaders,
      query: {
        legalEntityId: Schema.optionalKey(Uuid),
        assignee: Schema.optionalKey(Schema.String),
        tier: Schema.optionalKey(Schema.NumberFromString.pipe(Schema.decodeTo(TicketTier))),
        limit: Schema.optionalKey(limit),
      },
      success: Schema.Array(Ticket),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("getTicket", "/helpdesk/tickets/:id", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Ticket,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listTicketEvents", "/helpdesk/tickets/:id/events", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Schema.Array(TicketEvent),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listHelpdeskAgents", "/helpdesk/agents", {
      headers: TenantHeaders,
      query: { legalEntityId: Schema.optionalKey(Uuid) },
      success: Schema.Array(Schema.String),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listTicketCategories", "/helpdesk/categories", {
      headers: TenantHeaders,
      success: Schema.Array(Schema.String),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listIncidents", "/helpdesk/incidents", {
      headers: TenantHeaders,
      query: {
        status: Schema.optionalKey(Schema.Literals(["open", "resolved"])),
        limit: Schema.optionalKey(limit),
      },
      success: Schema.Array(Incident),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("assignTicket", "/helpdesk/tickets/:id/assign", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ assignee: Schema.String }),
      success: Ticket,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("transitionTicket", "/helpdesk/tickets/:id/transition", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ to: Schema.Literals(["in_progress", "waiting"]) }),
      success: Ticket,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("raiseTicket", "/helpdesk/tickets/:id/raise", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ note: Schema.String }),
      success: Ticket,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("returnTicket", "/helpdesk/tickets/:id/return", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ note: Schema.String }),
      success: Ticket,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("resolveTicket", "/helpdesk/tickets/:id/resolve", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ resolution: Schema.String }),
      success: Ticket,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("closeTicket", "/helpdesk/tickets/:id/close", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Ticket,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("reopenTicket", "/helpdesk/tickets/:id/reopen", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Ticket,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listTicketMessages", "/helpdesk/tickets/:id/messages", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Schema.Array(TicketMessage),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("sendTicketMessage", "/helpdesk/tickets/:id/messages", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ body: Schema.String }),
      success: TicketMessage,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("askTicketRequester", "/helpdesk/tickets/:id/ask", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({
        body: Schema.String,
        reason: Schema.String,
        reviewAt: Schema.String,
      }),
      success: Ticket,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("reprioritizeTicket", "/helpdesk/tickets/:id/priority", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({
        priority: Schema.optionalKey(TicketPriority),
        impact: Schema.optionalKey(TicketLevel),
        urgency: Schema.optionalKey(TicketLevel),
        note: Schema.String,
      }),
      success: Ticket,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listTicketClocks", "/helpdesk/tickets/:id/clocks", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Schema.Array(TicketClock),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("getServiceTargets", "/helpdesk/legal-entities/:id/targets", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Schema.Array(ServiceTarget),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.put("setServiceTargets", "/helpdesk/legal-entities/:id/targets", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ targets: Schema.Array(ServiceTarget), ...RuleChangeNote }),
      success: Schema.Array(ServiceTarget),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("signServiceAgreement", "/helpdesk/service-agreements", {
      headers: TenantHeaders,
      payload: SignAgreementPayload,
      success: ServiceAgreement,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listServiceAgreements", "/helpdesk/service-agreements", {
      headers: TenantHeaders,
      query: { legalEntityId: Uuid, customerId: Schema.optionalKey(Uuid) },
      success: Schema.Array(ServiceAgreement),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("endServiceAgreement", "/helpdesk/service-agreements/:id/end", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ endsOn: CalendarDate, reason: Schema.String }),
      success: ServiceAgreement,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("serviceReport", "/helpdesk/legal-entities/:id/service-report", {
      params: { id: Uuid },
      headers: TenantHeaders,
      query: { from: CalendarDate, to: CalendarDate, customerId: Schema.optionalKey(Uuid) },
      success: Schema.Array(ServiceReportLine),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("agreementUse", "/helpdesk/service-agreements/:id/use", {
      params: { id: Uuid },
      headers: TenantHeaders,
      query: { on: CalendarDate },
      success: AgreementUse,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listTicketTime", "/helpdesk/tickets/:id/time", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Schema.Array(TimeEntry),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("recordTicketTime", "/helpdesk/tickets/:id/time", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: RecordTimePayload,
      success: TimeEntry,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("withdrawTicketTime", "/helpdesk/time/:id/withdraw", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ reason: WithdrawTimeInput.fields.reason }),
      success: TimeEntry,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listTicketReturns", "/helpdesk/tickets/:id/customer-returns", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Schema.Array(TicketReturn),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("openTicketReturn", "/helpdesk/tickets/:id/customer-returns", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: OpenCustomerReturnPayload,
      success: TicketReturn,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listHandovers", "/helpdesk/handovers", {
      query: { status: Schema.optionalKey(HandoverStatus), limit: Schema.optionalKey(limit) },
      headers: TenantHeaders,
      success: Schema.Array(Handover),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("createHandover", "/helpdesk/handovers", {
      payload: Schema.Struct({ recipient: Schema.String, tickets: Schema.Array(HandoverTicket) }),
      headers: TenantHeaders,
      success: Handover,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("acceptHandover", "/helpdesk/handovers/:id/accept", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Handover,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("returnHandover", "/helpdesk/handovers/:id/return", {
      params: { id: Uuid },
      payload: Schema.Struct({ reason: Schema.String }),
      headers: TenantHeaders,
      success: Handover,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("createIncident", "/helpdesk/incidents", {
      headers: TenantHeaders,
      payload: Schema.Struct({ title: Schema.String }),
      success: Incident,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("getIncident", "/helpdesk/incidents/:id", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Incident,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("linkTicketToIncident", "/helpdesk/incidents/:id/tickets", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ ticketId: Uuid }),
      success: Incident,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("resolveIncident", "/helpdesk/incidents/:id/resolve", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ resolution: Schema.String }),
      success: Incident,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )

const HelpdeskHttpApi = moduleApi(HelpdeskHttpGroup)

export const HelpdeskHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  // Sales answers for the return that a ticket opens (ADR-0286).
  ApprovalLegalEntityMismatch: "conflict",
  ApprovalRateMissing: "conflict",
  DeliveryNotFound: "not_found",
  DeliveryNotProven: "conflict",
  HandoverAlreadyDecided: "conflict",
  HandoverNotFound: "not_found",
  HandoverRecipientRefused: "conflict",
  HandoverTicketRefused: "conflict",
  IncidentInvalidState: "conflict",
  IncidentNotFound: "not_found",
  ReturnExceedsDelivery: "conflict",
  ReturnIdInUse: "conflict",
  ReturnOfOneOrder: "conflict",
  ServiceAgreementNotFound: "not_found",
  ServiceAgreementOverlaps: "conflict",
  ServiceAgreementPeriodInvalid: "conflict",
  TicketAlreadyInIncident: "conflict",
  TicketAskRefused: "conflict",
  TicketAssigneeRefused: "conflict",
  TicketCustomerRefused: "conflict",
  TicketInvalidState: "conflict",
  TicketNotFound: "not_found",
  TicketReturnRefused: "conflict",
  TicketSourceRefused: "conflict",
  TicketSubjectRefused: "conflict",
  TicketTierInvalid: "conflict",
  TimeEntryNotFound: "not_found",
  TimeEntryRefused: "conflict",
})

export const HelpdeskHttpHandlers = HttpApiBuilder.group(HelpdeskHttpApi, "Helpdesk", (handlers) =>
  Effect.gen(function* () {
    const helpdesk = yield* HelpdeskService

    return handlers
      .handle(
        "listHelpdeskAgents",
        Effect.fn("Http.Helpdesk.listHelpdeskAgents")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.listAgents({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "listTicketCategories",
        Effect.fn("Http.Helpdesk.listTicketCategories")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.listCategories({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "listIncidents",
        Effect.fn("Http.Helpdesk.listIncidents")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.listIncidents({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "createTicket",
        Effect.fn("Http.Helpdesk.createTicket")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.createTicket({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "listMyTickets",
        Effect.fn("Http.Helpdesk.listMyTickets")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.listMine({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "helpdeskQueue",
        Effect.fn("Http.Helpdesk.helpdeskQueue")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.queue({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "getTicket",
        Effect.fn("Http.Helpdesk.getTicket")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.getTicket({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
            }),
          )
        }),
      )
      .handle(
        "listTicketEvents",
        Effect.fn("Http.Helpdesk.listTicketEvents")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.listEvents({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
            }),
          )
        }),
      )
      .handle(
        "assignTicket",
        Effect.fn("Http.Helpdesk.assignTicket")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.assign({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "transitionTicket",
        Effect.fn("Http.Helpdesk.transitionTicket")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.transition({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "raiseTicket",
        Effect.fn("Http.Helpdesk.raiseTicket")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.raise({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "returnTicket",
        Effect.fn("Http.Helpdesk.returnTicket")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.returnTicket({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "resolveTicket",
        Effect.fn("Http.Helpdesk.resolveTicket")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.resolve({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "closeTicket",
        Effect.fn("Http.Helpdesk.closeTicket")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.close({ principal, tenantId: headers["x-tenant-id"], ticketId: params.id }),
          )
        }),
      )
      .handle(
        "reopenTicket",
        Effect.fn("Http.Helpdesk.reopenTicket")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.reopen({ principal, tenantId: headers["x-tenant-id"], ticketId: params.id }),
          )
        }),
      )
      .handle(
        "listTicketMessages",
        Effect.fn("Http.Helpdesk.listTicketMessages")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.listMessages({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
            }),
          )
        }),
      )
      .handle(
        "sendTicketMessage",
        Effect.fn("Http.Helpdesk.sendTicketMessage")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.sendMessage({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "askTicketRequester",
        Effect.fn("Http.Helpdesk.askTicketRequester")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.askRequester({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "reprioritizeTicket",
        Effect.fn("Http.Helpdesk.reprioritizeTicket")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.reprioritize({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listTicketClocks",
        Effect.fn("Http.Helpdesk.listTicketClocks")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.listClocks({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
            }),
          )
        }),
      )
      .handle(
        "getServiceTargets",
        Effect.fn("Http.Helpdesk.getServiceTargets")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.getTargets({
              principal,
              tenantId: headers["x-tenant-id"],
              legalEntityId: params.id,
            }),
          )
        }),
      )
      .handle(
        "setServiceTargets",
        Effect.fn("Http.Helpdesk.setServiceTargets")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.setTargets({
              principal,
              tenantId: headers["x-tenant-id"],
              legalEntityId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "signServiceAgreement",
        Effect.fn("Http.Helpdesk.signServiceAgreement")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.signAgreement({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "listServiceAgreements",
        Effect.fn("Http.Helpdesk.listServiceAgreements")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.listAgreements({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "endServiceAgreement",
        Effect.fn("Http.Helpdesk.endServiceAgreement")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.endAgreement({
              principal,
              tenantId: headers["x-tenant-id"],
              agreementId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "serviceReport",
        Effect.fn("Http.Helpdesk.serviceReport")(function* ({ headers, params, query }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.serviceReport({
              principal,
              tenantId: headers["x-tenant-id"],
              legalEntityId: params.id,
              ...query,
            }),
          )
        }),
      )
      .handle(
        "agreementUse",
        Effect.fn("Http.Helpdesk.agreementUse")(function* ({ headers, params, query }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.agreementUse({
              principal,
              tenantId: headers["x-tenant-id"],
              agreementId: params.id,
              ...query,
            }),
          )
        }),
      )
      .handle(
        "listTicketTime",
        Effect.fn("Http.Helpdesk.listTicketTime")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.listTime({ principal, tenantId: headers["x-tenant-id"], ticketId: params.id }),
          )
        }),
      )
      .handle(
        "recordTicketTime",
        Effect.fn("Http.Helpdesk.recordTicketTime")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.recordTime({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "withdrawTicketTime",
        Effect.fn("Http.Helpdesk.withdrawTicketTime")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.withdrawTime({
              principal,
              tenantId: headers["x-tenant-id"],
              entryId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listTicketReturns",
        Effect.fn("Http.Helpdesk.listTicketReturns")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.listCustomerReturns({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
            }),
          )
        }),
      )
      .handle(
        "openTicketReturn",
        Effect.fn("Http.Helpdesk.openTicketReturn")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.openCustomerReturn({
              principal,
              tenantId: headers["x-tenant-id"],
              ticketId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listHandovers",
        Effect.fn("Http.Helpdesk.listHandovers")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.listHandovers({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "createHandover",
        Effect.fn("Http.Helpdesk.createHandover")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.createHandover({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "acceptHandover",
        Effect.fn("Http.Helpdesk.acceptHandover")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.acceptHandover({
              principal,
              tenantId: headers["x-tenant-id"],
              handoverId: params.id,
            }),
          )
        }),
      )
      .handle(
        "returnHandover",
        Effect.fn("Http.Helpdesk.returnHandover")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.returnHandover({
              principal,
              tenantId: headers["x-tenant-id"],
              handoverId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "createIncident",
        Effect.fn("Http.Helpdesk.createIncident")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.createIncident({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "getIncident",
        Effect.fn("Http.Helpdesk.getIncident")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.getIncident({
              principal,
              tenantId: headers["x-tenant-id"],
              incidentId: params.id,
            }),
          )
        }),
      )
      .handle(
        "linkTicketToIncident",
        Effect.fn("Http.Helpdesk.linkTicketToIncident")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.linkTicket({
              principal,
              tenantId: headers["x-tenant-id"],
              incidentId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "resolveIncident",
        Effect.fn("Http.Helpdesk.resolveIncident")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* HelpdeskHttpErrors.apiEffect(
            helpdesk.resolveIncident({
              principal,
              tenantId: headers["x-tenant-id"],
              incidentId: params.id,
              ...payload,
            }),
          )
        }),
      )
  }),
)
