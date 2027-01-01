import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"

/**
 * Value rules for the identifier schemes a localization knows, such as a taxpayer number. The
 * runtime provides it from the installed localizations (ADR-0111); a scheme without a rule is
 * accepted as given.
 */
export interface IdentifierSchemes {
  /** The reason a value is not valid for the scheme, or undefined when it is, or no rule exists. */
  readonly rejection: (input: {
    readonly provider: string
    readonly scheme: string
    readonly value: string
  }) => string | undefined
  /** The same for the number of a place, given the identifiers of the party that owns it (ADR-0205). */
  readonly placeRejection: (input: {
    readonly scheme: string
    readonly value: string
    readonly ownerIdentifiers: ReadonlyArray<{ readonly scheme: string; readonly value: string }>
  }) => string | undefined
}

export const IdentifierSchemes = Context.Service<IdentifierSchemes>("tumaata/IdentifierSchemes")

/** Adds the rules of one localization to those that the Layers under it contribute. */
export const contributeIdentifierSchemes = (added: IdentifierSchemes) =>
  Layer.effect(
    IdentifierSchemes,
    Effect.map(Effect.serviceOption(IdentifierSchemes), (others): IdentifierSchemes => {
      const below = Option.getOrUndefined(others)

      return {
        rejection: (input) => added.rejection(input) ?? below?.rejection(input),
        placeRejection: (input) => added.placeRejection(input) ?? below?.placeRejection(input),
      }
    }),
  )
