import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { ruleChanges } from "../../../../db/schema/authorization.ts"
import { Database } from "../../../foundation/mod.ts"
import { AuthorizationService, type Capability } from "./contract.ts"
import { AuthorizationDenied } from "./errors.ts"
import {
  RuleChange,
  RuleHistoryInput,
  RuleHistoryService,
  RuleReaders,
} from "./rule-history-contract.ts"

export const makeRuleHistoryService = Effect.gen(function* () {
  const readers = yield* RuleReaders
  const database = yield* Database
  const authorization = yield* AuthorizationService

  /** Where the caller reads the rules of one capability; undefined where nowhere. */
  const reachOf = (
    { principal, tenantId }: Schema.Schema.Type<typeof RuleHistoryInput>,
    capability: Capability,
  ) =>
    authorization
      .legalEntityReach({ principal, tenantId, capability })
      .pipe(Effect.catchTag("AuthorizationDenied", () => Effect.succeed(undefined)))

  const list = Effect.fn("RuleHistoryService.list")(function* (
    input: Schema.Codec.Encoded<typeof RuleHistoryInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(RuleHistoryInput)(input)
    const { tenantId, rule, subject, legalEntityId, text, before } = decoded

    const asked = Map.groupBy(
      Object.entries(readers).filter(([name]) => rule === undefined || name === rule),
      ([, capability]) => capability,
    )

    const readable = yield* Effect.forEach([...asked], ([capability, rules]) =>
      reachOf(decoded, capability).pipe(
        Effect.map((reach) =>
          reach === undefined
            ? []
            : [
                and(
                  inArray(
                    ruleChanges.rule,
                    rules.map(([name]) => name),
                  ),
                  reach === "tenant" ? undefined : inArray(ruleChanges.legalEntityId, [...reach]),
                ),
              ],
        ),
      ),
    )

    if (readable.flat().length === 0) {
      const [capability = "authorization.role.read"] = asked.keys()

      return yield* Effect.fail(new AuthorizationDenied({ tenantId, capability }))
    }

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(ruleChanges)
          .where(
            and(
              eq(ruleChanges.tenantId, tenantId),
              or(...readable.flat()),
              subject === undefined ? undefined : eq(ruleChanges.subject, subject),
              legalEntityId === undefined
                ? undefined
                : eq(ruleChanges.legalEntityId, legalEntityId),
              text === undefined
                ? undefined
                : sql`strpos(lower(${ruleChanges.reason}), lower(${text})) > 0`,
              before === undefined ? undefined : lt(ruleChanges.id, before),
            ),
          )
          .orderBy(desc(ruleChanges.id))
          .limit(100),
      "authorization.rule_change.list",
    )

    return yield* Schema.decodeUnknownEffect(Schema.Array(RuleChange))(
      rows.map(({ createdAt, ...row }) => ({ ...row, changedAt: createdAt.toISOString() })),
    )
  })

  return { list } satisfies RuleHistoryService
})

export const RuleHistoryLive = Layer.effect(RuleHistoryService, makeRuleHistoryService)
