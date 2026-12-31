/**
 * Proof port (ADR-0291). A module states a rule as an invariant or a transition of an aggregate and
 * asks here whether every state and every input keeps it.
 *
 * The rules are locked: a rule that disappears, or allows more than its lock file says, fails the
 * test. Changing one on purpose is a decision of the owner, made with `UPDATE_VERIFY_LOCK=1` and
 * reviewed in the diff of the lock file. Never run that to make a test pass.
 *
 * Only tests load this file. The solver and the parser are development dependencies.
 */
import * as Verify from "@alchemy.run/domain/Verify"
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"

export type ProofOptions = {
  /** The file that declares the aggregate. */
  readonly source: URL
  /** The lock file, committed beside the proof. */
  readonly lock: URL
}

/**
 * Proves every rule of the aggregate for every state and every input. Fails when a rule is broken,
 * holds only in the sequences tried, or was weakened since it was locked.
 */
export const proveRules = (
  aggregate: Parameters<typeof Verify.aggregate>[0] & {
    readonly definition: { readonly invariants?: object; readonly transitions?: object }
  },
  { source, lock }: ProofOptions,
) =>
  Verify.aggregate(aggregate, {
    source,
    lock,
    require: {
      proved: Object.keys({
        ...aggregate.definition.invariants,
        ...aggregate.definition.transitions,
      }),
    },
  }).pipe(Effect.provide(NodeServices.layer))
