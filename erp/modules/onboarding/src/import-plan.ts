import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { ImportRowError } from "./contract.ts"
import type { StoredImportRow } from "./store.ts"

export interface ImportScope {
  readonly principal: Schema.Codec.Encoded<typeof Principal>
  readonly tenantId: string
  readonly today: string
}

/** The Parties that this source imported, by their source id. */
export type FindParties = (
  sourceIds: ReadonlyArray<string>,
) => Effect.Effect<ReadonlyMap<string, string>, DatabaseFailure>

/** What an import does with its new rows. */
export interface ImportPlan<Failure> {
  /** By row number, the owner commands that create the record and return its native id. */
  readonly creates: ReadonlyMap<number, Effect.Effect<string, Failure>>
  /** The rows the owner would refuse, as far as its reads can tell. */
  readonly refused: ReadonlyArray<{
    readonly rowNumber: number
    readonly errors: ReadonlyArray<ImportRowError>
  }>
}

/** Decodes the stored rows of one object kind. */
export const decodeRows = <Fields>(
  schema: Schema.Codec<Fields, unknown>,
  rows: ReadonlyArray<StoredImportRow>,
) =>
  Effect.forEach(rows, ({ rowNumber, fields }) =>
    Schema.decodeUnknownEffect(schema)(fields).pipe(
      Effect.map((decoded) => ({ rowNumber, fields: decoded })),
    ),
  )

/** Decides for each row on its owner commands, or on the errors that refuse it. */
export const planEach = <Fields, Failure>(
  rows: ReadonlyArray<{ readonly rowNumber: number; readonly fields: Fields }>,
  decide: (fields: Fields) => Effect.Effect<string, Failure> | ReadonlyArray<ImportRowError>,
): ImportPlan<Failure> => {
  const creates = new Map<number, Effect.Effect<string, Failure>>()
  const refused: Array<{ rowNumber: number; errors: ReadonlyArray<ImportRowError> }> = []

  for (const { rowNumber, fields } of rows) {
    const outcome = decide(fields)

    if (Effect.isEffect(outcome)) creates.set(rowNumber, outcome)
    else refused.push({ rowNumber, errors: outcome })
  }

  return { creates, refused }
}
