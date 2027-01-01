import { eq, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import { featureChoices } from "../../../../db/schema/features.ts"
import { Database } from "../../../foundation/mod.ts"
import { AuthService } from "../../auth/mod.ts"
import { AuthorizationService, changeRule, scopedCommand } from "../../authorization/mod.ts"
import type { Feature } from "../../module/mod.ts"
import {
  ChooseFeatureInput,
  FeatureCapabilities,
  FeatureNotFound,
  FeatureOnForAll,
  FeatureService,
  FeaturesInput,
  type FeatureState,
} from "./contract.ts"

type Company = {
  /** The day now and the day the company started, both in the time zone of the company. */
  readonly today: string
  readonly startedOn: string
  readonly choices: ReadonlyMap<string, boolean>
}

/** Days compare as text, because they are written year first. */
export const stateOf = (feature: Feature, { today, startedOn, choices }: Company): FeatureState => {
  const chosen = choices.get(feature.id)
  const { id, title, change, deliveredOn, onForAllFrom } = feature
  const about = { id, title, change, deliveredOn, onForAllFrom }

  if (today >= onForAllFrom) return { ...about, on: true, because: "on_for_all" }

  if (chosen !== undefined) return { ...about, on: chosen, because: "chosen" }

  return startedOn >= deliveredOn
    ? { ...about, on: true, because: "new_company" }
    : { ...about, on: false, because: "not_chosen" }
}

const makeFeatureService = Effect.fnUntraced(function* (features: ReadonlyArray<Feature>) {
  const database = yield* Database
  const auth = yield* AuthService
  const authorized = scopedCommand(yield* AuthorizationService)
  const byId = new Map(features.map((feature) => [feature.id, feature]))

  const companyOf = Effect.fnUntraced(function* (tenantId: string) {
    const day = yield* auth.currentTenantDay(tenantId)

    const choices = yield* database.query(
      (db) =>
        db
          .select({ feature: featureChoices.feature, isOn: featureChoices.isOn })
          .from(featureChoices)
          .where(eq(featureChoices.tenantId, tenantId)),
      "features.feature_choice.list",
    )

    return {
      today: day?.date ?? "",
      startedOn: day?.startedOn ?? "",
      choices: new Map(choices.map(({ feature, isOn }) => [feature, isOn])),
    }
  })

  const declared = (id: string) => {
    const feature = byId.get(id)

    return feature === undefined
      ? Effect.fail(new FeatureNotFound({ feature: id }))
      : Effect.succeed(feature)
  }

  const list = Effect.fn("FeatureService.list")(function* (
    input: Schema.Codec.Encoded<typeof FeaturesInput>,
  ) {
    const { tenantId } = yield* authorized(FeaturesInput, FeatureCapabilities.read)(input)

    if (features.length === 0) return []

    const company = yield* companyOf(tenantId)

    return features.map((feature) => stateOf(feature, company))
  })

  const choose = Effect.fn("FeatureService.choose")(function* (
    input: Schema.Codec.Encoded<typeof ChooseFeatureInput>,
  ) {
    const {
      principal,
      tenantId,
      feature: id,
      on,
      reason,
      reference,
    } = yield* authorized(ChooseFeatureInput, FeatureCapabilities.configure)(input)

    const feature = yield* declared(id)
    const before = stateOf(feature, yield* companyOf(tenantId))

    if (before.because === "on_for_all") {
      return yield* Effect.fail(new FeatureOnForAll({ feature: id, since: feature.onForAllFrom }))
    }

    yield* changeRule(database, {
      tenantId,
      changedBy: principal.userAccountId,
      rule: "features.feature",
      subject: id,
      note: { reason, reference },
      read: companyOf(tenantId).pipe(
        Effect.map((company) => ({ on: stateOf(feature, company).on })),
      ),
      write: database.query(
        (db) =>
          db
            .insert(featureChoices)
            .values({ tenantId, feature: id, isOn: on, changedBy: principal.userAccountId })
            .onConflictDoUpdate({
              target: [featureChoices.tenantId, featureChoices.feature],
              set: { isOn: on, changedBy: principal.userAccountId, updatedAt: sql`now()` },
            }),
        "features.feature_choice.set",
      ),
    })

    return stateOf(feature, yield* companyOf(tenantId))
  })

  const isOn = Effect.fn("FeatureService.isOn")(function* (tenantId: string, id: string) {
    const feature = yield* declared(id)

    return stateOf(feature, yield* companyOf(tenantId)).on
  })

  return { list, choose, isOn } satisfies FeatureService
})

/** Built from what the installed modules declare. */
export const featuresLayer = (features: ReadonlyArray<Feature>) =>
  Layer.effect(FeatureService, makeFeatureService(features))
