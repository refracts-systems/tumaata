// HTTP adapter for this extension (ADR-0094, ADR-0134). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"

import {
  ApiErrors,
  BaseApiErrorPolicy,
  BearerAuth,
  CurrentPrincipal,
  TenantHeaders,
  Uuid,
  apiErrorMapping,
  moduleApi,
} from "../../framework/modules/http/mod.ts"
import {
  DecisionRecord,
  DecisionStatus,
  DecisionSummary,
  GovernanceService,
  NoteSummary,
  ReadLogEntry,
  RestrictedNote,
} from "./mod.ts"

const limit = Schema.NumberFromString.pipe(
  Schema.check(Schema.isInt()),
  Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
)

export const GovernanceHttpGroup = HttpApiGroup.make("Governance")
  .add(
    HttpApiEndpoint.get("listDecisionRecords", "/governance/decisions", {
      headers: TenantHeaders,
      query: { status: Schema.optionalKey(DecisionStatus), limit: Schema.optionalKey(limit) },
      success: Schema.Array(DecisionSummary),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("requestDecisionRecord", "/governance/decisions", {
      headers: TenantHeaders,
      payload: Schema.Struct({
        legalEntityId: Uuid,
        title: Schema.String,
        request: Schema.String,
        reason: Schema.String,
        ifApproved: Schema.String,
        ifRejected: Schema.String,
        supersedesId: Schema.optionalKey(Uuid),
      }),
      success: DecisionSummary,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("readDecisionRecord", "/governance/decisions/:id", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: DecisionRecord,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("decideDecisionRecord", "/governance/decisions/:id/decision", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ decision: Schema.Literals(["approve", "reject"]) }),
      success: DecisionSummary,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("withdrawDecisionRecord", "/governance/decisions/:id/withdraw", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: DecisionSummary,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listRestrictedNotes", "/governance/notes", {
      headers: TenantHeaders,
      query: { limit: Schema.optionalKey(limit) },
      success: Schema.Array(NoteSummary),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("writeRestrictedNote", "/governance/notes", {
      headers: TenantHeaders,
      payload: Schema.Struct({
        title: Schema.String,
        body: Schema.String,
        readers: Schema.Array(Schema.String),
        subjectType: Schema.optionalKey(Schema.String),
        subjectId: Schema.optionalKey(Uuid),
      }),
      success: NoteSummary,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("readRestrictedNote", "/governance/notes/:id", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: RestrictedNote,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("addNoteReader", "/governance/notes/:id/readers", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ userAccountId: Schema.String }),
      success: Schema.Void,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("removeNoteReader", "/governance/notes/:id/readers/remove", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ userAccountId: Schema.String }),
      success: Schema.Void,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listGovernanceReads", "/governance/reads", {
      headers: TenantHeaders,
      query: { targetId: Schema.optionalKey(Uuid), limit: Schema.optionalKey(limit) },
      success: Schema.Array(ReadLogEntry),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )

const GovernanceHttpApi = moduleApi(GovernanceHttpGroup)

export const GovernanceHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  DecisionNotSupersedable: "conflict",
  DecisionRecordClosed: "conflict",
  DecisionRecordNotFound: "not_found",
  NoteAuthorStays: "conflict",
  NoteReaderNotMember: "conflict",
  RestrictedNoteNotFound: "not_found",
})

export const GovernanceHttpHandlers = HttpApiBuilder.group(
  GovernanceHttpApi,
  "Governance",
  (handlers) =>
    Effect.gen(function* () {
      const governance = yield* GovernanceService

      return handlers
        .handle(
          "listDecisionRecords",
          Effect.fn("Http.Governance.listDecisionRecords")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* GovernanceHttpErrors.apiEffect(
              governance.listDecisions({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "requestDecisionRecord",
          Effect.fn("Http.Governance.requestDecisionRecord")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* GovernanceHttpErrors.apiEffect(
              governance.requestDecision({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "readDecisionRecord",
          Effect.fn("Http.Governance.readDecisionRecord")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* GovernanceHttpErrors.apiEffect(
              governance.readDecision({
                principal,
                tenantId: headers["x-tenant-id"],
                decisionId: params.id,
              }),
            )
          }),
        )
        .handle(
          "decideDecisionRecord",
          Effect.fn("Http.Governance.decideDecisionRecord")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* GovernanceHttpErrors.apiEffect(
              governance.decide({
                principal,
                tenantId: headers["x-tenant-id"],
                decisionId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "withdrawDecisionRecord",
          Effect.fn("Http.Governance.withdrawDecisionRecord")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* GovernanceHttpErrors.apiEffect(
              governance.withdrawDecision({
                principal,
                tenantId: headers["x-tenant-id"],
                decisionId: params.id,
              }),
            )
          }),
        )
        .handle(
          "listRestrictedNotes",
          Effect.fn("Http.Governance.listRestrictedNotes")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* GovernanceHttpErrors.apiEffect(
              governance.listNotes({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "writeRestrictedNote",
          Effect.fn("Http.Governance.writeRestrictedNote")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* GovernanceHttpErrors.apiEffect(
              governance.writeNote({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "readRestrictedNote",
          Effect.fn("Http.Governance.readRestrictedNote")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* GovernanceHttpErrors.apiEffect(
              governance.readNote({
                principal,
                tenantId: headers["x-tenant-id"],
                noteId: params.id,
              }),
            )
          }),
        )
        .handle(
          "addNoteReader",
          Effect.fn("Http.Governance.addNoteReader")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* GovernanceHttpErrors.apiEffect(
              governance.addNoteReader({
                principal,
                tenantId: headers["x-tenant-id"],
                noteId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "removeNoteReader",
          Effect.fn("Http.Governance.removeNoteReader")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* GovernanceHttpErrors.apiEffect(
              governance.removeNoteReader({
                principal,
                tenantId: headers["x-tenant-id"],
                noteId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "listGovernanceReads",
          Effect.fn("Http.Governance.listGovernanceReads")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* GovernanceHttpErrors.apiEffect(
              governance.listReads({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
    }),
)
