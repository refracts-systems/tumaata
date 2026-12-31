import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

import * as Domain from "../../../../framework/foundation/domain-model/mod.ts"
import { decideSettlement, SettlementDecision } from "../src/settlement-decision.ts"

/**
 * One document and the settlements of one source, in minor units (BIL-SET-1). It asks the decision
 * that `applySettlement` asks. The document keeps the last source, which is enough to state a
 * replay and a conflict; how many sources a document has does not change what one of them may take.
 */
const DocumentId = Schema.String.pipe(Schema.brand("ProvenDocumentId"))

const Amount = Schema.BigInt.check(Schema.isGreaterThanBigInt(0n))

export class Exceeds extends Domain.Rejection("Exceeds") {}

export class Conflict extends Domain.Rejection("Conflict") {}

export class NotPosted extends Domain.Rejection("NotPosted") {}

export class Posted extends Domain.Event("Posted", { total: Amount }) {}

export class Settled extends Domain.Event("Settled", {
  source: Schema.String,
  amount: Amount,
  openAfter: Schema.BigInt,
}) {}

export class Post extends Domain.Command("Post", {
  input: { target: DocumentId, total: Amount },
  events: [Posted],
}) {}

export class Settle extends Domain.Command("Settle", {
  input: { target: DocumentId, source: Schema.String, amount: Amount },
  events: [Settled],
  rejects: [NotPosted, Exceeds, Conflict],
}) {}

const None = Schema.TaggedStruct("None", {})

const Open = Schema.TaggedStruct("Open", {
  total: Schema.BigInt,
  open: Schema.BigInt,
  settled: Schema.BigInt,
  lastSource: Schema.NullOr(Schema.String),
  lastAmount: Schema.BigInt,
})

export class SettledDocument extends Domain.Aggregate("SettledDocument", {
  id: DocumentId,
  state: Schema.Union([None, Open]),
  initial: None.make({}),
  commands: [Post, Settle],
  keyOf: (cmd) => cmd.target,
  decide: {
    Post: (document, cmd) =>
      Predicate.isTagged(document, "Open") ? [] : [new Posted({ total: cmd.total })],
    Settle: (document, cmd) => {
      if (!Predicate.isTagged(document, "Open")) return new NotPosted()

      const decision = decideSettlement({
        open: document.open,
        amount: cmd.amount,
        prior: document.lastSource === cmd.source ? document.lastAmount : undefined,
      })

      return SettlementDecision.$match(decision, {
        Replay: () => [],
        Conflict: () => new Conflict(),
        ExceedsOpenAmount: () => new Exceeds(),
        Apply: ({ openAfter }) => [
          new Settled({ source: cmd.source, amount: cmd.amount, openAfter }),
        ],
      })
    },
  },
  evolve: {
    Posted: (_, event) => ({
      _tag: "Open" as const,
      total: event.total,
      open: event.total,
      settled: 0n,
      lastSource: null,
      lastAmount: 0n,
    }),
    Settled: (document, event) =>
      Predicate.isTagged(document, "Open")
        ? {
            ...document,
            open: event.openAfter,
            settled: document.settled + event.amount,
            lastSource: event.source,
            lastAmount: event.amount,
          }
        : document,
  },
  invariants: {
    OpenIsNeverNegative: (document) => !Predicate.isTagged(document, "Open") || document.open >= 0n,
    OpenAndSettledMakeTheTotal: (document) =>
      !Predicate.isTagged(document, "Open") || document.open + document.settled === document.total,
  },
  transitions: {
    ASettlementNeverRaisesTheOpenAmount: ({ before, after }) =>
      !Predicate.isTagged(before, "Open") ||
      (Predicate.isTagged(after, "Open") && after.open <= before.open),
    ThePostedTotalNeverChanges: ({ before, after }) =>
      !Predicate.isTagged(before, "Open") ||
      (Predicate.isTagged(after, "Open") && after.total === before.total),
  },
}) {}
