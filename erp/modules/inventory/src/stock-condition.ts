import * as Schema from "effect/Schema"

/** The closed list of conditions (ADR-0197): only `available` stock is reserved or delivered. */
export const StockCondition = Schema.Literals(["available", "inspection", "blocked"])

export const UnusableCondition = Schema.Literals(["inspection", "blocked"])
