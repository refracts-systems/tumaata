import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  type DatabaseFailure,
  DottedName,
  InstantString,
  TrimmedText,
  Uuid,
} from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import type { Capability } from "./contract.ts"
import type { AuthorizationDenied } from "./errors.ts"

/** Only `https`, so that opening it from the history runs nothing and is not readable on the way. */
const Link = TrimmedText(2000).check(
  Schema.makeFilter((value) => /^https:\/\/[^\s/]+/i.test(value) && URL.canParse(value), {
    expected: "an https address",
  }),
)

/** What everybody says who changes a rule (ADR-0277). */
export const RuleChangeNote = {
  reason: TrimmedText(1000),
  /** Where the longer talk is: a message, a recording, or minutes. */
  reference: Schema.optionalKey(Link),
}

export type RuleChangeNote = {
  readonly reason: string
  readonly reference?: string | null | undefined
}

export const RuleChange = Schema.Struct({
  id: Uuid,
  /** Which kind of rule, named by its owner, such as `billing.bill_tolerance`. */
  rule: DottedName,
  /** Which one of them, when a tenant has several beside its legal entities. */
  subject: Schema.NullOr(Schema.String),
  /** Null when the rule holds for the whole tenant. */
  legalEntityId: Schema.NullOr(Uuid),
  /** What counted before, also when that was the default; null when there was no such rule. */
  before: Schema.Json,
  /** What counts since; null when the rule was taken away. */
  after: Schema.Json,
  reason: Schema.String,
  reference: Schema.NullOr(Schema.String),
  changedBy: Schema.String,
  changedAt: InstantString,
})

export type RuleChange = Schema.Schema.Type<typeof RuleChange>

export const RuleHistoryQuery = Schema.Struct({
  rule: Schema.optionalKey(DottedName),
  subject: Schema.optionalKey(TrimmedText(256)),
  legalEntityId: Schema.optionalKey(Uuid),
  /** Words of the reason. */
  text: Schema.optionalKey(TrimmedText(200)),
  /** The id of the last change already read. */
  before: Schema.optionalKey(Uuid),
})

export const RuleHistoryInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  ...RuleHistoryQuery.fields,
})

/** Which capability reads each kind of rule: who may read a rule may read why it is so. */
export type RuleReaders = Readonly<Record<string, Capability>>

export const RuleReaders = Context.Service<RuleReaders>("tumaata/RuleReaders")

export interface RuleHistoryService {
  /**
   * The latest 100 changes, the newest first, of the rules the caller may read. A caller who may read
   * none of them, or not the one asked for, is denied.
   */
  readonly list: (
    input: Schema.Codec.Encoded<typeof RuleHistoryInput>,
  ) => Effect.Effect<
    ReadonlyArray<RuleChange>,
    AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
}

export const RuleHistoryService = Context.Service<RuleHistoryService>("tumaata/RuleHistoryService")
