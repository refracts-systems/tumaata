import * as Schema from "effect/Schema"

import * as Domain from "../../../../framework/foundation/domain-model/mod.ts"
import { taxMinorOn } from "../src/contract.ts"

/**
 * The tax of one line, in cents and ten-thousandths of a percent (TAX-CALC-1). It asks the
 * function that computes every line. The state keeps what went in, so the rules can compare the
 * answer with the exact product.
 */
const LineId = Schema.String.pipe(Schema.brand("ProvenTaxLineId"))

const NotNegative = Schema.BigInt.check(Schema.isGreaterThanOrEqualToBigInt(0n))

const amounts = { base: NotNegative, rate: NotNegative }

export class Taxed extends Domain.Event("Taxed", { ...amounts, tax: Schema.BigInt }) {}

export class TaxTheLine extends Domain.Command("TaxTheLine", {
  input: { target: LineId, ...amounts },
  events: [Taxed],
}) {}

export class TaxedLine extends Domain.Aggregate("TaxedLine", {
  id: LineId,
  state: Schema.Struct({ base: Schema.BigInt, rate: Schema.BigInt, tax: Schema.BigInt }),
  initial: { base: 0n, rate: 0n, tax: 0n },
  commands: [TaxTheLine],
  keyOf: (cmd) => cmd.target,
  decide: {
    TaxTheLine: (_, cmd) => [
      new Taxed({ base: cmd.base, rate: cmd.rate, tax: taxMinorOn(cmd.base, cmd.rate) }),
    ],
  },
  evolve: {
    Taxed: (_, event) => ({ base: event.base, rate: event.rate, tax: event.tax }),
  },
  invariants: {
    TaxIsNeverNegative: (line) => line.tax >= 0n,
    // Twice the distance to the exact tax is at most one cent, and a half goes up.
    TaxIsRoundedHalfUp: (line) =>
      line.tax * 2_000_000n - line.base * line.rate * 2n <= 1_000_000n &&
      line.base * line.rate * 2n - line.tax * 2_000_000n < 1_000_000n,
  },
}) {}
