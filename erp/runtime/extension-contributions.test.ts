import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  type ChartTemplate,
  ChartTemplateRegistry,
  contributeChartTemplates,
} from "../modules/accounting/mod.ts"
import { contributeIdentifierSchemes, IdentifierSchemes } from "../modules/party/mod.ts"

// SAFETY: the registry hands a chart on without reading it, so an empty one is enough here.
const chart = {} as ChartTemplate

const localization = (country: string) =>
  Layer.mergeAll(
    contributeIdentifierSchemes({
      rejection: ({ provider, value }) =>
        provider === country && value === "" ? `${country} number is empty` : undefined,
      placeRejection: () => undefined,
    }),
    contributeChartTemplates({ [country]: chart }),
  )

describe("contributions of extensions", () => {
  it.effect("keeps the rules and charts of two localizations side by side", () =>
    Effect.gen(function* () {
      const schemes = yield* IdentifierSchemes
      const { templates } = yield* ChartTemplateRegistry

      const empty = (provider: string) =>
        schemes.rejection({ provider, scheme: "taxpayer", value: "" })

      assert.deepStrictEqual(
        [empty("north"), empty("south"), empty("east")],
        ["north number is empty", "south number is empty", undefined],
      )
      assert.deepStrictEqual(Object.keys(templates), ["north", "south"])
    }).pipe(Effect.provide(localization("south").pipe(Layer.provideMerge(localization("north"))))),
  )
})
