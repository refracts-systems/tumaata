import { and, desc, eq, lte } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { legalEntityDocumentColors } from "../../../../db/schema/party.ts"
import {
  isReadableAccent,
  SolidColor,
} from "../../../../framework/foundation/document-template/mod.ts"
import {
  Database,
  type DatabaseFailure,
  isDatabaseConstraint,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { PartyCapabilities } from "./capabilities.ts"
import { DocumentColorTooPale, LegalEntityNotFound } from "./errors.ts"

const EntityInput = { principal: Principal, tenantId: Uuid, legalEntityId: Uuid }

export const GetDocumentColorInput = Schema.Struct(EntityInput)

/** Null gives the color back to each form. */
export const SetDocumentColorInput = Schema.Struct({
  ...EntityInput,
  color: Schema.NullOr(SolidColor),
})

export const DocumentColorChange = Schema.Struct({
  color: Schema.NullOr(SolidColor),
  setBy: Schema.String,
  setAt: Schema.String,
})

/** The one color on the printed documents of a legal entity (ADR-0271). */
export const DocumentColor = Schema.Struct({
  legalEntityId: Uuid,
  /** Null when each form still has its own. */
  color: Schema.NullOr(SolidColor),
  /** The latest changes, the newest first. */
  changes: Schema.Array(DocumentColorChange),
})

export type DocumentColor = typeof DocumentColor.Type

type ColorFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface DocumentColorService {
  /** For the owner of a document that already authorized its reader; undefined when none was set. */
  readonly printedWith: (document: {
    readonly tenantId: string
    readonly legalEntityId: string
    /** When the document was issued, so that it reprints the same. A draft has none. */
    readonly issuedAt?: string
  }) => Effect.Effect<string | undefined, DatabaseFailure>
  readonly get: (
    input: Schema.Codec.Encoded<typeof GetDocumentColorInput>,
  ) => Effect.Effect<DocumentColor, ColorFailure>
  readonly set: (
    input: Schema.Codec.Encoded<typeof SetDocumentColorInput>,
  ) => Effect.Effect<DocumentColor, ColorFailure | DocumentColorTooPale | LegalEntityNotFound>
}

export const DocumentColorService = Context.Service<DocumentColorService>(
  "tumaata/DocumentColorService",
)

const maxChanges = 50

export const makeDocumentColorService = Effect.gen(function* () {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)

  const changesOf = (
    { tenantId, legalEntityId }: { readonly tenantId: string; readonly legalEntityId: string },
    limit: number,
    until?: Date,
  ) =>
    database.query(
      (db) =>
        db
          .select({
            color: legalEntityDocumentColors.color,
            setBy: legalEntityDocumentColors.setBy,
            setAt: legalEntityDocumentColors.setAt,
          })
          .from(legalEntityDocumentColors)
          .where(
            and(
              eq(legalEntityDocumentColors.tenantId, tenantId),
              eq(legalEntityDocumentColors.legalEntityId, legalEntityId),
              until === undefined ? undefined : lte(legalEntityDocumentColors.setAt, until),
            ),
          )
          .orderBy(desc(legalEntityDocumentColors.setAt), desc(legalEntityDocumentColors.id))
          .limit(limit),
      "party.document_color.read",
    )

  const printedWith: DocumentColorService["printedWith"] = Effect.fn(
    "DocumentColorService.printedWith",
  )(function* ({ issuedAt, ...entity }) {
    const until = issuedAt === undefined ? undefined : new Date(issuedAt)
    const [change] = yield* changesOf(entity, 1, until)

    return change?.color ?? undefined
  })

  const read = Effect.fnUntraced(function* (tenantId: string, legalEntityId: string) {
    const changes = yield* changesOf({ tenantId, legalEntityId }, maxChanges)

    return {
      legalEntityId,
      color: changes[0]?.color ?? null,
      changes: changes.map((change) => ({ ...change, setAt: change.setAt.toISOString() })),
    } satisfies DocumentColor
  })

  const get = Effect.fn("DocumentColorService.get")(function* (
    input: Schema.Codec.Encoded<typeof GetDocumentColorInput>,
  ) {
    const { tenantId, legalEntityId } = yield* authorized(
      GetDocumentColorInput,
      PartyCapabilities.partyRead,
    )(input)

    return yield* read(tenantId, legalEntityId)
  })

  const set = Effect.fn("DocumentColorService.set")(function* (
    input: Schema.Codec.Encoded<typeof SetDocumentColorInput>,
  ) {
    const { principal, tenantId, legalEntityId, color } = yield* authorized(
      SetDocumentColorInput,
      PartyCapabilities.legalEntityConfigure,
    )(input)

    if (color !== null && !isReadableAccent(color)) {
      return yield* Effect.fail(new DocumentColorTooPale({ tenantId, legalEntityId, color }))
    }

    yield* database
      .query(
        (db) =>
          db
            .insert(legalEntityDocumentColors)
            .values({ tenantId, legalEntityId, color, setBy: principal.userAccountId }),
        "party.document_color.set",
      )
      .pipe(
        Effect.mapError((error) =>
          isDatabaseConstraint(error, "legal_entity_document_colors_entity_fkey", "23503")
            ? new LegalEntityNotFound({ tenantId, legalEntityId })
            : error,
        ),
      )

    return yield* read(tenantId, legalEntityId)
  })

  return { printedWith, get, set } satisfies DocumentColorService
})

export const DocumentColorsLive = Layer.effect(DocumentColorService, makeDocumentColorService)
